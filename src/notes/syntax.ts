import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, Language, type LanguageSupport, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { tags } from "@lezer/highlight";
import type { MarkdownConfig, MarkdownParser } from "@lezer/markdown";

import { TAG } from "./reading";

const HIGHLIGHT = { resolve: "Highlight", mark: "HighlightMark" };
const isSpace = (code: number): boolean => code < 0 || code === 32 || code === 9 || code === 10;

interface Source {
  length: number;
  read(from: number, to: number): string;
}

/** Whether a note starts with properties. A `---` that has no end is only a line. */
function hasProperties(source: Source): boolean {
  if (!/^\ufeff?---[ \t]*\n([\w\p{L}-][^:\n]*:|---[ \t]*(\n|$))/u.test(source.read(0, Math.min(source.length, 1000)))) return false;
  // They are short: seldom more than the first part is read.
  for (let size = 4000; ; size *= 4) {
    const all = size >= source.length;
    // Only the end of the note ends a line too, not the end of a part.
    if ((all ? /\n---[ \t]*(\n|$)/ : /\n---[ \t]*\n/).test(source.read(0, all ? source.length : size))) return true;
    if (all) return false;
  }
}

/** By the parse that is under way, as its blocks see only a line at a time. */
const withProperties = new WeakMap<object, boolean>();

/** What Obsidian adds to Markdown: `[[links]]`, `![[embeds]]`, `==marks==`, `#tags` and properties. */
const obsidian: MarkdownConfig = {
  wrap(parse, input, fragments, ranges) {
    const properties = hasProperties(input);
    const [first] = fragments;
    // Their end can be far from where the text changed, so what was read before may not hold any more.
    const before = first?.from === 0 && first.offset === 0 ? first.tree.topNode.firstChild?.name === "Properties" : properties;
    const next = before === properties ? parse : noteMarkdown.parser.startParse(input, [], ranges);
    if (next === parse) withProperties.set(parse, properties);
    return next;
  },
  defineNodes: ["Properties", "WikiLink", "WikiEmbed", "Highlight", "HighlightMark", "Tag"],
  parseBlock: [
    {
      name: "Properties",
      before: "HorizontalRule",
      parse(context, line) {
        if (context.lineStart !== 0 || !withProperties.get(context)) return false;
        while (context.nextLine() && line.text.trimEnd() !== "---") {
          // Until the second mark.
        }
        context.nextLine();
        context.addElement(context.elt("Properties", 0, context.prevLineEnd()));
        return true;
      },
    },
  ],
  parseInline: [
    {
      name: "WikiLink",
      before: "Link",
      parse(context, next, position) {
        const embed = next === 33;
        const start = position + (embed ? 1 : 0);
        if ((!embed && next !== 91) || context.slice(start, Math.min(start + 2, context.end)) !== "[[") return -1;
        const found = /^\[\[[^[\]\n]+\]\]/.exec(context.slice(start, context.end));
        if (!found) return -1;
        return context.addElement(context.elt(embed ? "WikiEmbed" : "WikiLink", position, start + found[0].length));
      },
    },
    {
      name: "Tag",
      before: "Link",
      parse(context, next, position) {
        if (next !== 35) return -1;
        const before = position > context.offset ? context.char(position - 1) : -1;
        if (!isSpace(before) && before !== 40) return -1;
        const found = TAG.exec(context.slice(position, context.end));
        return found ? context.addElement(context.elt("Tag", position, position + found[0].length)) : -1;
      },
    },
    {
      name: "Highlight",
      after: "Emphasis",
      parse(context, next, position) {
        if (next !== 61 || context.char(position + 1) !== 61 || context.char(position + 2) === 61) return -1;
        const before = position > context.offset ? context.char(position - 1) : -1;
        const after = position + 2 < context.end ? context.char(position + 2) : -1;
        return context.addDelimiter(HIGHLIGHT, position, position + 2, !isSpace(after), !isSpace(before));
      },
    },
  ],
};

/** Without code blocks, whose own languages are wrapped around it. */
const noteMarkdown: Language = new Language(markdownLanguage.data, (markdownLanguage.parser as MarkdownParser).configure(obsidian), [], "markdown");

export function noteLanguage(): LanguageSupport {
  return markdown({ base: noteMarkdown, codeLanguages: languages, completeHTMLTags: false });
}

export const noteHighlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.strong, fontWeight: "700" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: tags.strikethrough, textDecoration: "line-through" },
    { tag: tags.heading, fontWeight: "650" },
    { tag: tags.link, color: "var(--accent)" },
    { tag: tags.url, color: "var(--muted)" },
    { tag: tags.monospace, fontFamily: '"JetBrains Mono", Menlo, monospace', fontSize: "0.88em" },
    { tag: [tags.processingInstruction, tags.contentSeparator], color: "var(--muted)" },
    { tag: tags.keyword, color: "#d58bff" },
    { tag: [tags.string, tags.special(tags.string)], color: "#8be36b" },
    { tag: [tags.number, tags.bool, tags.null], color: "#e0a06b" },
    { tag: [tags.comment, tags.meta], color: "#8b90a0" },
    { tag: [tags.typeName, tags.className], color: "#ffd166" },
    { tag: [tags.propertyName, tags.attributeName], color: "#8fc7d4" },
    { tag: tags.function(tags.variableName), color: "#7aa7ff" },
  ]),
);
