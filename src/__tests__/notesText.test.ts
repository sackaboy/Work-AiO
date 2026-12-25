// @vitest-environment jsdom
import { CompletionContext } from "@codemirror/autocomplete";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { completeNotes } from "../notes/complete";
import { fillTemplate, formatDate } from "../notes/daily";
import { graphOf } from "../notes/graph";
import { createResolver, headingsOf, linkTo, sectionOf, splitLink } from "../notes/links";
import { livePreview } from "../notes/livePreview";
import { type Links, propertiesOf, renderNote } from "../notes/reading";
import { noteLanguage } from "../notes/syntax";
import { all, byId, click, flush, maybe } from "./helpers";

const drawDiagram = vi.hoisted(() => vi.fn(async (code: string) => `<svg data-code="${code.trim()}"></svg>`));
vi.mock("../notes/diagram", () => ({ drawDiagram }));

const FILES = ["Note.md", "Deep/Er/Same.md", "A/Same.md", "B/Same.md", "B/from.md", "Gia\u0323\u0302.md", "B/picture.png"];

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("links", () => {
  it("lead where they do in Obsidian", () => {
    const resolve = createResolver(FILES);
    const to = (target: string) => resolve("B/from.md", target, true);
    expect(to("note")).toBe("Note.md");
    expect(to("Note.md")).toBe("Note.md");
    expect(to("Same")).toBe("B/Same.md");
    expect(to("Er/Same")).toBe("Deep/Er/Same.md");
    expect(resolve("Note.md", "Same", true)).toBe("A/Same.md");
    expect(to("Gi\u1ead")).toBe("Gia\u0323\u0302.md");
    expect(to("picture.png")).toBe("B/picture.png");
    expect(to("picture")).toBeNull();
    expect(to("")).toBe("B/from.md");
    expect(resolve("B/from.md", "../Note.md", false)).toBe("Note.md");
    expect(resolve("B/from.md", "Same.md", false)).toBe("B/Same.md");
    expect(resolve("B/from.md", "../../Note.md", false)).toBeNull();
    expect(linkTo(resolve, "B/from.md", "Note.md")).toBe("Note");
    expect(linkTo(resolve, "B/from.md", "A/Same.md")).toBe("A/Same");
  });

  it("have a target, a place and a label", () => {
    expect(splitLink("A/Note")).toEqual({ target: "A/Note", anchor: "", label: "A/Note" });
    expect(splitLink("Note#Part|text")).toEqual({ target: "Note", anchor: "Part", label: "text" });
    expect(splitLink("Note\\|text")).toEqual({ target: "Note", anchor: "", label: "text" });
    expect(splitLink("#Part")).toEqual({ target: "", anchor: "Part", label: "Part" });
  });

  it("find headings and blocks, but none in code", () => {
    const text = "---\na: b\n---\n# One\n```\n# code\n```\n## Two **bold** [[Note|x]] ##\ntext\n\n- item ^id\n\n# Three: end\nlast";
    expect(headingsOf(text)).toEqual([
      { level: 1, text: "One", line: 4 },
      { level: 2, text: "Two bold x", line: 8 },
      { level: 1, text: "Three: end", line: 13 },
    ]);
    expect(sectionOf(text, "two bold x")).toEqual({ from: 8, to: 13 });
    expect(sectionOf(text, "One#Two bold x")).toEqual({ from: 8, to: 13 });
    expect(sectionOf(text, "Three end")).toEqual({ from: 13, to: 15 });
    expect(sectionOf(text, "^id")).toEqual({ from: 11, to: 12 });
    expect(sectionOf(text, "code")).toBeNull();
    expect(headingsOf("> ```\n> # code\n\n# After").map((heading) => heading.text)).toEqual(["After"]);
    const list = "- ```sh\n  # code\n  ```\n# One\n1. ~~~\n   # code\n   ~~~\n# Two\n```\n```js\n# code\n```\n# Three";
    expect(headingsOf(list).map((heading) => heading.text)).toEqual(["One", "Two", "Three"]);
    expect(headingsOf("text\n\n    ```\n    # code\n\n    # code\n# One\n- item\n\n      # Two\n").map((heading) => heading.text)).toEqual(["One"]);
  });
});

describe("daily notes and templates", () => {
  const date = new Date(2026, 11, 5, 8, 7);
  it("write dates as Obsidian does", () => {
    expect(formatDate("YYYY-MM-DD", date)).toBe("2026-12-05");
    expect(formatDate("YYYY/MM/[Day] D dddd", date)).toBe("2026/12/Day 5 Saturday");
    expect(formatDate("YYYY-MM-DD dd ddd d E", date)).toBe("2026-12-05 Sa Sat 6 6");
    expect(formatDate("MMMM Do YYYY [Q]Q Mo DDD DDDD", date)).toBe("December 5th 2026 Q4 12th 339 339");
    expect(formatDate("h:mm a A k s", date)).toBe("8:07 am AM 8 0");
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 30].map((day) => formatDate("Do", new Date(2026, 0, day)))).toEqual(
      ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "30th"],
    );
    // Weeks begin on Sunday, and those of ISO on Monday; both can belong to another year than the day.
    const weeks = (year: number, month: number, day: number) => formatDate("gggg-[W]ww w GGGG-[W]WW W", new Date(year, month, day));
    expect(weeks(2026, 11, 24)).toBe("2026-W52 52 2026-W52 52");
    expect(weeks(2026, 11, 31)).toBe("2027-W01 1 2026-W53 53");
    expect(weeks(2027, 0, 3)).toBe("2027-W02 2 2026-W53 53");
    expect(weeks(2027, 0, 4)).toBe("2027-W02 2 2027-W01 1");
    expect(fillTemplate("# {{title}}\n{{date}} {{time}} {{date:DD/MM}} {{other}}", "$& x", date)).toBe("# $& x\n2026-12-05 08:07 05/12 {{other}}");
    // A vault can say how both are written when nothing else is asked for.
    const own = { date_format: "DD/MM/YYYY", time_format: "HH[h]mm" };
    expect(fillTemplate("{{date}} {{time}} {{date:YYYY}}", "", date, own)).toBe("05/12/2026 08h07 2026");
  });
});

describe("graph", () => {
  it("joins notes once, whichever way they link", () => {
    const note = (path: string, links: string[]) => ({ path, links, tags: [], aliases: [] });
    const { nodes, links } = graphOf([note("a.md", ["b.md", "x.png", "gone.md"]), note("b.md", ["a.md"]), note("c.md", [])]);
    expect(links).toEqual([{ source: "a.md", target: "b.md" }]);
    expect(nodes.map((node) => node.degree)).toEqual([1, 1, 0]);
  });
});

function fakeLinks(notes: Record<string, string> = {}) {
  return {
    resolve: createResolver([...Object.keys(notes), "Note.md", "Folder/a.png", "file.pdf"]),
    open: vi.fn<Links["open"]>(),
    openUrl: vi.fn<Links["openUrl"]>(),
    openTag: vi.fn<Links["openTag"]>(),
    readNote: async (path: string) => notes[path],
    readImage: async (path: string) => `data:image/png;base64,${path}`,
  };
}

describe("reading", () => {
  it("never runs what a note contains", () => {
    const links = fakeLinks();
    const element = renderNote(
      links,
      "x.md",
      '<img src=x onerror=alert(1)> <script>alert(1)</script>\n\n[a](javascript:alert(1)) [[<b>x</b>|"><img src=x>]] #tag"onx ![["><script>]]\n\n---\n',
    );
    document.body.append(element);
    expect(element.querySelectorAll("script, img, b").length).toBe(0);
    expect([...element.querySelectorAll("a")].some((link) => /javascript/i.test(link.getAttribute("href") ?? ""))).toBe(false);
    for (const link of element.querySelectorAll("*")) for (const { name } of link.attributes) expect(name.startsWith("on")).toBe(false);
  });

  it("opens links, addresses and tags through the app", () => {
    const links = fakeLinks();
    const element = renderNote(links, "B/x.md", "[[Note#Part|see]] [[Gone]] [md](../My%20note.md#A%20b) [web](https://a.b/c) https://c.d #việc/nhỏ");
    document.body.append(element);
    const found = [...element.querySelectorAll("a")];
    expect(found.map((link) => link.textContent)).toEqual(["see", "Gone", "md", "web", "https://c.d", "#việc/nhỏ"]);
    expect(found.map((link) => link.classList.contains("missing"))).toEqual([false, true, false, false, false, false]);
    for (const link of found) {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(links.open.mock.calls).toEqual([
      ["B/x.md", { target: "Note", anchor: "Part" }, true],
      ["B/x.md", { target: "Gone", anchor: "" }, true],
      ["B/x.md", { target: "../My note.md", anchor: "A b" }, false],
    ]);
    expect(links.openUrl.mock.calls).toEqual([["https://a.b/c"], ["https://c.d"]]);
    expect(links.openTag.mock.calls).toEqual([["việc/nhỏ"]]);
  });

  it("makes no link of a mail address", () => {
    const element = renderNote(fakeLinks(), "x.md", "me@example.com");
    expect(element.querySelector("a")).toBeNull();
  });

  it("opens an address inside of a footnote", () => {
    const links = fakeLinks();
    const element = renderNote(links, "x.md", "text[^1]\n\n[^1]: see [web](https://a.b/c)");
    document.body.append(element);
    click(element.querySelector<HTMLElement>('.footnotes a[href="https://a.b/c"]')!);
    expect(links.openUrl).toHaveBeenCalledWith("https://a.b/c");
  });

  it("shows what Obsidian adds to Markdown", async () => {
    const text = [
      "---",
      "tags: [a, b]",
      'up: "[[Note]]"',
      "---",
      "==marked **bold**== %%hidden%% `[[code]]`",
      "",
      "> [!warning]- Careful *now*",
      "> body",
      "",
      "- [ ] open",
      "- [x] done",
      "",
      "| a | b |",
      "| --- | --- |",
      "| [[Note\\|n]] | 2 |",
      "",
      "text[^1]",
      "",
      "[^1]: the footnote",
      "",
      "```mermaid",
      "graph TD",
      "```",
    ].join("\n");
    const toggleTask = vi.fn();
    const element = renderNote(fakeLinks(), "x.md", text, { toggleTask });
    document.body.append(element);
    await flush();
    expect(byId(element, "properties").textContent).toBe("tags#a #bupNote");
    expect(element.querySelector("mark")!.innerHTML).toBe("marked <strong>bold</strong>");
    expect(element.textContent).not.toContain("hidden");
    expect(element.querySelector("code")!.textContent).toBe("[[code]]");
    const callout = element.querySelector<HTMLElement>("details.callout")!;
    expect(callout.dataset.type).toBe("warning");
    expect(callout.hasAttribute("open")).toBe(false);
    expect(callout.querySelector("summary")!.textContent).toBe("Careful now");
    expect(callout.textContent).toContain("body");
    expect(element.querySelector("td a")!.textContent).toBe("n");
    expect(element.querySelector(".footnotes")!.textContent).toContain("the footnote");
    expect(element.querySelector(".diagram svg")).not.toBeNull();

    const boxes = all<HTMLInputElement>(element, "task-box");
    expect(boxes.map((box) => box.checked)).toEqual([false, true]);
    click(boxes[1]);
    // Counted from 0, with the properties.
    expect(toggleTask).toHaveBeenCalledWith(10);
  });

  it("shows pictures and other notes in a note", async () => {
    const notes = { "Other.md": "# Top\nintro\n## Part\npart [[Note]] ![[Self]]", "Self.md": "me ![[Self]]" };
    const links = fakeLinks(notes);
    const element = renderNote(links, "x.md", "![[a.png|120]] ![alt](Folder/a.png) ![[Other#Part]] ![[Gone]] ![[Other#Nope]]");
    document.body.append(element);
    await flush(20);
    const [first, second] = element.querySelectorAll("img");
    expect([first.getAttribute("src"), first.width]).toEqual(["data:image/png;base64,Folder/a.png", 120]);
    expect(second.alt).toBe("alt");
    const shown = element.querySelector<HTMLElement>(".note-embed.note")!;
    expect(shown.textContent).toContain("part Note");
    expect(shown.textContent).not.toContain("intro");
    // A note that shows itself comes to an end.
    expect(shown.textContent).toContain("too many notes in each other");
    expect(element.textContent).toContain("“Gone” was not found");
    expect(element.textContent).toContain("“Other > Nope” was not found");
    // A link in it starts from there, and is followed once.
    click(shown.querySelector<HTMLElement>(":scope > .note-text a.note-link")!);
    expect(links.open.mock.calls).toEqual([["Other.md", { target: "Note", anchor: "" }, true]]);
  });

  it("does not show notes in each other without end", async () => {
    const links = fakeLinks({ "Self.md": Array(20).fill("![[Self]]").join(" ") });
    const element = renderNote(links, "x.md", "![[Self]]");
    document.body.append(element);
    await flush(60);
    expect(element.querySelectorAll(".note-embed.note").length).toBeLessThanOrEqual(200);
    expect(element.textContent).toContain("too many notes");
  });

  it("reads the start of a note that begins with a byte order mark", () => {
    const text = "\ufeff---\na: 1\n---\n# One";
    expect(propertiesOf(text).values).toEqual([{ name: "a", items: ["1"] }]);
    expect(headingsOf(text)).toEqual([{ level: 1, text: "One", line: 4 }]);
    expect(headingsOf("\ufeff# One")).toHaveLength(1);
    expect(renderNote(fakeLinks(), "x.md", "\ufeff# One").querySelector("h1")!.textContent).toBe("One");
    const state = EditorState.create({ doc: text, extensions: [noteLanguage()] });
    expect(ensureSyntaxTree(state, text.length, 5000)!.topNode.firstChild!.name).toBe("Properties");
  });

  it("reads properties", () => {
    expect(propertiesOf("---\na: 1\nlist:\n  - x\n  - \"y: z\"\nempty:\n---\ntext")).toEqual({
      lines: 7,
      values: [
        { name: "a", items: ["1"] },
        { name: "list", items: ["x", "y: z"] },
        { name: "empty", items: [] },
      ],
    });
    expect(propertiesOf("---\nno end").lines).toBe(0);
  });
});

describe("live preview", () => {
  function edit(doc: string, cursor: number, links = fakeLinks()) {
    const toggleTask = vi.fn();
    const state = EditorState.create({ doc, selection: { anchor: cursor }, extensions: [noteLanguage(), livePreview({ links, source: () => "x.md", toggleTask })] });
    ensureSyntaxTree(state, doc.length, 5000);
    const view = new EditorView({ state, parent: document.body });
    view.focus();
    view.dispatch({ selection: { anchor: cursor } });
    return { view, links, toggleTask, shown: () => [...view.contentDOM.children].map((line) => line.textContent) };
  }

  it("hides signs except where the cursor is", () => {
    const doc = "# Title\n**bold** and *it* `code` ==m==\n[[Note|label]] [web](https://a.b)\n> quote\nend";
    const { view, shown } = edit(doc, doc.length);
    expect(shown()).toEqual(["Title", "bold and it code m", "label web", "quote", "end"]);
    view.dispatch({ selection: { anchor: 0 } });
    expect(shown()[0]).toBe("# Title");
    view.dispatch({ selection: { anchor: 10 } });
    expect(shown()[1]).toBe("**bold** and it code m");
    view.dispatch({ selection: EditorSelection.range(doc.indexOf("label"), doc.indexOf("label") + 2) });
    expect(shown()[2]).toBe("[[Note|label]] web");
    // The text itself never changes.
    expect(view.state.doc.toString()).toBe(doc);
  });

  it("draws tables, callouts and diagrams until the cursor is in them", async () => {
    const doc = "start\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n> [!tip] T\n> body\n\n```mermaid\ngraph TD\n```\n";
    const { view } = edit(doc, 0);
    await flush();
    expect(view.contentDOM.querySelector("table")).not.toBeNull();
    expect(view.contentDOM.querySelector(".callout")).not.toBeNull();
    expect(view.contentDOM.querySelector(".diagram svg")).not.toBeNull();
    view.dispatch({ selection: { anchor: doc.indexOf("| 1") } });
    expect(view.contentDOM.querySelector("table")).toBeNull();
    expect(view.contentDOM.querySelector(".callout")).not.toBeNull();
  });

  it("opens links with a click, and ticks tasks", () => {
    const doc = "[[Note#P]] #tag\n- [ ] task\nend";
    const { view, links, toggleTask } = edit(doc, doc.length);
    const press = (selector: string) =>
      view.contentDOM.querySelector(selector)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    press(".live-link");
    expect(links.open).toHaveBeenCalledWith("x.md", { target: "Note", anchor: "P" }, true);
    press(".live-tag");
    expect(links.openTag).toHaveBeenCalledWith("tag");
    click(byId(view.contentDOM, "task-box"));
    expect(toggleTask).toHaveBeenCalledWith(2);
    // Where the link is edited, a click only moves the cursor.
    view.dispatch({ selection: { anchor: 3 } });
    press(".live-link");
    expect(links.open).toHaveBeenCalledTimes(1);
  });

  it("makes no link of a mail address", () => {
    const { view } = edit("me@example.com\nend", 18);
    expect(view.contentDOM.querySelector(".live-link")).toBeNull();
  });

  it("copes with a link that goes on in the next line", () => {
    const doc = "a [label](\nhttps://a.b) [x](https://a.b\n\"title\") end\nlast";
    const { view } = edit(doc, doc.length);
    expect(view.contentDOM.textContent).toContain("label");
    expect(view.contentDOM.querySelector(".live-open")).toBeNull();
  });

  it("takes properties as such, and a line as a line", () => {
    const { view } = edit("---\ntitle: a\n---\ntext", 20);
    expect(view.contentDOM.querySelectorAll(".live-properties").length).toBe(3);
    expect(view.contentDOM.querySelector(".live-heading")).toBeNull();
    const other = edit("---\nplain text\n\nend", 18);
    expect(other.view.contentDOM.querySelectorAll(".live-properties").length).toBe(0);
    expect(maybe(other.view.contentDOM, "task-box")).toBeNull();
  });

  it("reads all properties up to their end, whatever is between", () => {
    for (const inside of ["tags:\n\n- a\n- b", "title: a\n\n# note\nb: 1", "Ghi chú: a", ""]) {
      const doc = `---\n${inside}${inside && "\n"}---\nbody`;
      const { view } = edit(doc, doc.length);
      expect(view.contentDOM.querySelectorAll(".live-properties").length).toBe(doc.split("\n").length - 1);
      expect(view.contentDOM.querySelector(".live-heading")).toBeNull();
      view.destroy();
    }
  });

  it("does not take a longer line far below for the end of properties", () => {
    const start = "---\nk: v\n";
    const doc = `${start}${"x".repeat(4000 - start.length - 4)}\n----\nbody`;
    const state = EditorState.create({ doc, extensions: [noteLanguage()] });
    expect(ensureSyntaxTree(state, doc.length, 5000)!.topNode.firstChild!.name).toBe("HorizontalRule");
  });

  it("takes only the start of a note for properties while they have no end", () => {
    const doc = "---\nGhi chú: a **b** [[Note]]\nlast: c\n\nplain [[Note]]\n\n# Title\nend";
    const { view, shown } = edit(doc, doc.length);
    const properties = () => view.contentDOM.querySelectorAll(".live-properties").length;
    expect(properties()).toBe(0);
    expect(shown()).toEqual(["", "Ghi chú: a b Note", "last: c", "", "plain Note", "", "Title", "end"]);
    // They are properties as soon as the end is written, and no more when it goes.
    const place = doc.indexOf("\n\nplain");
    for (const letter of ["\n", "-", "-", "-"]) {
      const at = place + (letter === "\n" ? 0 : view.state.doc.lineAt(place + 1).length + 1);
      view.dispatch({ changes: { from: at, insert: letter } });
      ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    }
    view.dispatch({ selection: { anchor: 0 } });
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    expect(view.state.doc.line(4).text).toBe("---");
    expect(properties()).toBe(4);
    view.dispatch({ changes: { from: place + 3, to: place + 4 } });
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    view.dispatch({ selection: { anchor: 0 } });
    expect(properties()).toBe(0);
  });
});

describe("suggestions", () => {
  const complete = async (doc: string) => {
    const state = EditorState.create({ doc, extensions: [noteLanguage()] });
    const source = completeNotes(
      {
        files: () => [{ path: "Note.md", aliases: ["Other name"] }, { path: "A/Same.md", aliases: [] }, { path: "B/Same.md", aliases: [] }],
        tags: () => ["work"],
        resolve: createResolver(["Note.md", "A/Same.md", "B/Same.md"]),
        readNote: async () => "# First\n## Second",
      },
      () => "A/x.md",
    );
    return (await source(new CompletionContext(state, doc.length, false)))?.options.map((option) => option.label) ?? null;
  };

  it("offers notes, their headings and tags", async () => {
    expect(await complete("see [[")).toEqual(["Note", "Other name", "Same", "B/Same"]);
    expect(await complete("[[Note#")).toEqual(["First", "Second"]);
    expect(await complete("text #w")).toEqual(["#work"]);
    expect(await complete("a#w")).toBeNull();
    expect(await complete("#")).toBeNull();
    expect(await complete("```\n[[")).toBeNull();
  });
});
