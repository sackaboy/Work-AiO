import MarkdownIt from "markdown-it";
import footnotes from "markdown-it-footnote";

import { errorMessage } from "../api";
import { h } from "../dom";
import { drawDiagram } from "./diagram";
import { type LinkTarget, nameOf, isNote, type Resolve, sectionOf, splitLink, titleOf, withoutMark } from "./links";

/** What a rendered note needs from the app around it. */
export interface Links {
  resolve: Resolve;
  /** Opens a note, or makes one that is not there yet. */
  open(source: string, link: Pick<LinkTarget, "target" | "anchor">, wiki: boolean): void;
  openUrl(url: string): void;
  openTag(tag: string): void;
  readNote(path: string): Promise<string>;
  /** A picture of the vault as a `data:` address. */
  readImage(path: string): Promise<string>;
}

export interface RenderOptions {
  /** Ticks or unticks the task in this line of `text`, counted from 0. */
  toggleTask?(line: number): void;
  /** Something arrived later and changed the height. */
  resized?(): void;
  /** How many notes this one is shown in. */
  depth?: number;
  /** How many notes are shown in the outermost one so far. */
  embeds?: { count: number };
}

const MAX_DEPTH = 4;
/** Each of them can show others in turn, so a few lines could ask for thousands. */
const MAX_EMBEDS = 200;
export const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
export const TAG = /^#([\p{L}\p{M}\p{N}_/-]*[\p{L}\p{M}_/-][\p{L}\p{M}\p{N}_/-]*)/u;
const SCHEME = /^([a-z][a-z0-9+.-]*:|\/\/)/i;

const markdown = createMarkdown();

function createMarkdown() {
  // Markup in a note is shown as text: notes also come from others and from AI.
  const md = new MarkdownIt({ html: false, linkify: true, breaks: true }).use(footnotes);
  const escape = md.utils.escapeHtml;
  // Only `http(s)` addresses can be opened.
  md.linkify.set({ fuzzyEmail: false });

  md.inline.ruler.before("link", "wiki", (state, silent) => {
    const embed = state.src[state.pos] === "!";
    const start = state.pos + (embed ? 1 : 0);
    if (!state.src.startsWith("[[", start)) return false;
    const end = state.src.indexOf("]]", start + 2);
    if (end < 0 || end >= state.posMax) return false;
    const inner = state.src.slice(start + 2, end);
    if (!inner.trim() || /[[\]\n]/.test(inner)) return false;
    if (!silent) state.push(embed ? "wiki_embed" : "wiki_link", "", 0).content = inner;
    state.pos = end + 2;
    return true;
  });
  md.renderer.rules.wiki_link = (tokens, index) => {
    const { target, anchor, label } = splitLink(tokens[index].content);
    return `<a class="note-link" data-target="${escape(target)}" data-anchor="${escape(anchor)}">${escape(label)}</a>`;
  };
  md.renderer.rules.wiki_embed = (tokens, index) => `<span class="note-embed" data-embed="${escape(tokens[index].content)}"></span>`;

  md.inline.ruler.before("link", "tag", (state, silent) => {
    if (state.src[state.pos] !== "#" || (state.pos > 0 && !/[\s(]/.test(state.src[state.pos - 1]))) return false;
    const found = TAG.exec(state.src.slice(state.pos, state.posMax));
    if (!found) return false;
    if (!silent) state.push("tag", "", 0).content = found[1];
    state.pos += found[0].length;
    return true;
  });
  md.renderer.rules.tag = (tokens, index) => `<a class="note-tag" data-tag="${escape(tokens[index].content)}">#${escape(tokens[index].content)}</a>`;

  md.inline.ruler.before("emphasis", "highlight", (state, silent) => {
    if (!state.src.startsWith("==", state.pos)) return false;
    const end = state.src.indexOf("==", state.pos + 2);
    if (end < 0 || end >= state.posMax || !/^\S(.*\S)?$/s.test(state.src.slice(state.pos + 2, end))) return false;
    if (!silent) {
      const max = state.posMax;
      state.push("highlight_open", "mark", 1);
      state.pos += 2;
      state.posMax = end;
      state.md.inline.tokenize(state);
      state.push("highlight_close", "mark", -1);
      state.posMax = max;
    }
    state.pos = end + 2;
    return true;
  });
  // `%%comments%%` are only for who writes.
  md.inline.ruler.before("emphasis", "comment", (state, silent) => {
    if (!state.src.startsWith("%%", state.pos)) return false;
    const end = state.src.indexOf("%%", state.pos + 2);
    if (end < 0 || end >= state.posMax) return false;
    if (!silent) state.push("comment", "", 0);
    state.pos = end + 2;
    return true;
  });
  md.renderer.rules.comment = () => "";

  // Pictures of the vault are read through the app; the address alone leads nowhere.
  const image = md.renderer.rules.image!;
  md.renderer.rules.image = (tokens, index, options, env, self) => {
    const source = String(tokens[index].attrGet("src") ?? "");
    if (SCHEME.test(source)) return image(tokens, index, options, env, self);
    return `<span class="note-embed" data-image="${escape(source)}" data-label="${escape(tokens[index].content)}"></span>`;
  };

  const fence = md.renderer.rules.fence!;
  md.renderer.rules.fence = (tokens, index, options, env, self) =>
    tokens[index].info.trim().toLowerCase() === "mermaid"
      ? `<div class="diagram" data-code="${escape(tokens[index].content)}"></div>`
      : fence(tokens, index, options, env, self);

  md.core.ruler.push("lines", (state) => {
    state.tokens.forEach((token, index) => {
      if (token.map && token.nesting === 1) token.attrSet("data-line", String(token.map[0]));
      if (token.type !== "list_item_open") return;
      const inline = state.tokens[index + 2];
      const first = inline?.type === "inline" ? inline.children?.[0] : null;
      const task = first?.type === "text" ? /^\[([ xX])\]\s+/.exec(first.content) : null;
      if (!first || !task) return;
      first.content = first.content.slice(task[0].length);
      token.attrSet("data-task", task[1] === " " ? "open" : "done");
    });
  });
  return md;
}

export interface Properties {
  /** How many lines they take, with the marks around them. */
  lines: number;
  values: Array<{ name: string; items: string[] }>;
}

/** The properties between `---` at the start of a note. */
export function propertiesOf(text: string): Properties {
  const lines = withoutMark(text).split(/\r?\n/);
  const end = lines[0]?.trimEnd() === "---" ? lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---") : -1;
  if (end < 0) return { lines: 0, values: [] };
  const clean = (value: string): string => value.trim().replace(/^(["'])(.*)\1$/, "$2");
  const values: Properties["values"] = [];
  for (const line of lines.slice(1, end)) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    const named = /^([^\s:#-][^:]*):(?:\s+(.*))?$/.exec(line);
    if (item && values.length) values[values.length - 1].items.push(clean(item[1]));
    else if (named) {
      const value = (named[2] ?? "").trim();
      const list = /^\[(?!\[)(.*)\]$/.exec(value);
      values.push({ name: named[1].trim(), items: (list ? list[1].split(",") : [value]).map(clean).filter(Boolean) });
    } else if (line.trim() && values.length) values[values.length - 1].items.push(line.trim());
  }
  return { lines: end + 1, values };
}

/** Shows Markdown as it reads. `source` is the note it is from, where relative links start. */
export function renderNote(links: Links, source: string, text: string, options: RenderOptions = {}): HTMLElement {
  const depth = options.depth ?? 0;
  const element = h("div", { class: "note-text" });
  options = { embeds: { count: 0 }, ...options };
  const properties = propertiesOf(text);
  // Blank lines in their place, so that the lines below keep their numbers.
  const body = properties.lines ? "\n".repeat(properties.lines) + text.split(/\r?\n/).slice(properties.lines).join("\n") : withoutMark(text);
  // markdown-it escapes all text, and drops addresses such as `javascript:`.
  element.innerHTML = markdown.render(body, { docId: source });

  for (const link of element.querySelectorAll<HTMLElement>("a.note-link")) {
    link.setAttribute("href", "#");
    if (links.resolve(source, link.dataset.target!, true) === null) link.classList.add("missing");
  }
  for (const quote of element.querySelectorAll("blockquote")) makeCallout(quote);
  for (const item of element.querySelectorAll<HTMLElement>("li[data-task]")) {
    const box = h("input", { type: "checkbox", class: "task-box", testid: "task-box", disabled: !options.toggleTask || depth > 0 });
    box.checked = item.dataset.task === "done";
    box.addEventListener("click", (event) => {
      // The text decides; it is drawn again once it has changed.
      event.preventDefault();
      options.toggleTask?.(Number(item.dataset.line));
    });
    const first = item.firstElementChild;
    (first?.tagName === "P" ? first : item).prepend(box);
  }
  for (const table of element.querySelectorAll("table")) {
    const frame = h("div", { class: "table-frame" });
    table.replaceWith(frame);
    frame.append(table);
  }
  for (const place of element.querySelectorAll<HTMLElement>(".diagram")) void showDiagram(place, options);
  for (const place of element.querySelectorAll<HTMLElement>(".note-embed")) void showEmbed(links, source, place, depth, options);
  if (depth === 0 && properties.values.length) element.prepend(propertyTable(links, source, properties));

  const onClick = (event: MouseEvent): void => {
    const link = (event.target as Element).closest("a");
    if (!link || !element.contains(link)) return;
    // Nothing may ever leave the page itself.
    event.preventDefault();
    // Those of a note shown in here belong to that note.
    if (event.button !== 0 || link.closest(".note-text") !== element) return;
    const { target, anchor, tag } = link.dataset;
    const href = link.getAttribute("href") ?? "";
    if (tag !== undefined) links.openTag(tag);
    else if (target !== undefined) links.open(source, { target, anchor: anchor ?? "" }, true);
    else if (href.startsWith("#fn") && link.closest(".footnote-ref, .footnotes")) element.querySelector(`[id="${CSS.escape(href.slice(1))}"]`)?.scrollIntoView();
    else if (SCHEME.test(href)) links.openUrl(href);
    else {
      const [path, ...rest] = href.split("#");
      links.open(source, { target: decoded(path), anchor: decoded(rest.join("#")) }, false);
    }
  };
  element.addEventListener("click", onClick);
  element.addEventListener("auxclick", onClick);
  return element;
}

function decoded(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

function propertyTable(links: Links, source: string, { values }: Properties): HTMLElement {
  const shown = (name: string, item: string): HTMLElement | string => {
    const link = /^\[\[([^\]]+)\]\]$/.exec(item);
    if (link) {
      const { target, anchor, label } = splitLink(link[1]);
      return h("a", { class: "note-link", href: "#", data: { target, anchor }, text: label });
    }
    if (/^tags?$/i.test(name)) return h("a", { class: "note-tag", href: "#", data: { tag: item.replace(/^#/, "") }, text: item.replace(/^#?/, "#") });
    return /^https?:\/\/\S+$/.test(item) ? h("a", { href: item, text: item }) : item;
  };
  return h(
    "dl",
    { class: "properties", testid: "properties" },
    ...values.flatMap(({ name, items }) => [
      h("dt", { text: name }),
      h("dd", {}, ...items.flatMap((item, index) => (index ? [" ", shown(name, item)] : [shown(name, item)]))),
    ]),
  );
}

/** `> [!note] Title` at the start of a quote makes it a callout. */
function makeCallout(quote: HTMLQuoteElement): void {
  const first = quote.querySelector(":scope > p");
  const mark = first?.firstChild?.nodeType === Node.TEXT_NODE ? /^\[!([\w-]+)\]([+-]?)[ \t]*/.exec(first.firstChild.textContent!) : null;
  if (!first || !mark) return;
  first.firstChild!.textContent = first.firstChild!.textContent!.slice(mark[0].length);
  const type = mark[1].toLowerCase();
  const title: Node[] = [];
  while (first.firstChild && first.firstChild.nodeName !== "BR") title.push(first.removeChild(first.firstChild));
  first.firstChild?.remove();
  if (!first.textContent?.trim() && !first.children.length) first.remove();
  if (!title.some((node) => node.textContent?.trim())) title.splice(0, title.length, document.createTextNode(type[0].toUpperCase() + type.slice(1)));

  const foldable = mark[2] !== "";
  const callout = document.createElement(foldable ? "details" : "div");
  callout.className = "callout";
  callout.dataset.type = type;
  if (foldable && mark[2] === "+") callout.setAttribute("open", "");
  const head = document.createElement(foldable ? "summary" : "div");
  head.className = "callout-title";
  head.append(...title);
  callout.append(head, ...quote.childNodes);
  quote.replaceWith(callout);
}

async function showDiagram(place: HTMLElement, { resized }: RenderOptions): Promise<void> {
  try {
    // Mermaid cleans what it draws.
    place.innerHTML = await drawDiagram(place.dataset.code!);
  } catch (error) {
    place.replaceChildren(h("p", { class: "embed-problem", text: `This diagram cannot be drawn: ${errorMessage(error)}` }), h("pre", { text: place.dataset.code }));
  }
  resized?.();
}

async function showEmbed(links: Links, source: string, place: HTMLElement, depth: number, options: RenderOptions): Promise<void> {
  const wiki = place.dataset.embed !== undefined;
  const { target, anchor, label } = wiki
    ? splitLink(place.dataset.embed!)
    : { target: decoded(place.dataset.image!), anchor: "", label: place.dataset.label ?? "" };
  const path = links.resolve(source, target, wiki);
  const problem = (text: string): void => place.replaceChildren(h("span", { class: "embed-problem", text }));
  try {
    if (path === null) problem(`“${target}” was not found`);
    else if (IMAGE.test(path)) {
      const picture = h("img", { alt: label, src: await links.readImage(path) });
      // `![[picture.png|300]]` and `|300x200` give the size.
      const size = /^(\d+)(?:x(\d+))?$/.exec(label);
      if (size) picture.width = Number(size[1]);
      if (size?.[2]) picture.height = Number(size[2]);
      if (options.resized) picture.addEventListener("load", options.resized);
      place.replaceChildren(picture);
    } else if (!isNote(path)) {
      place.replaceChildren(h("a", { class: "note-link", href: "#", data: { target, anchor: "" }, text: nameOf(path) }));
    } else if (depth >= MAX_DEPTH) problem(`“${titleOf(path)}” is not shown: too many notes in each other`);
    else if (options.embeds && (options.embeds.count += 1) > MAX_EMBEDS) problem(`“${titleOf(path)}” is not shown: too many notes in this one`);
    else {
      const text = await links.readNote(path);
      const part = anchor ? sectionOf(text, anchor) : null;
      if (anchor && !part) problem(`“${label}” was not found`);
      else {
        const lines = text.split(/\r?\n/);
        const shown = part ? lines.slice(part.from - 1, part.to - 1).join("\n") : text;
        place.classList.add("note");
        place.replaceChildren(
          h("a", { class: "note-link embed-title", href: "#", data: { target, anchor }, text: anchor ? label : titleOf(path) }),
          renderNote(links, path, shown, { resized: options.resized, depth: depth + 1, embeds: options.embeds }),
        );
      }
    }
  } catch (error) {
    problem(errorMessage(error));
  }
  options.resized?.();
}
