import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, type LanguageSupport, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { tags } from "@lezer/highlight";
import type { MarkdownConfig } from "@lezer/markdown";

import { TAG } from "./reading";

const HIGHLIGHT = { resolve: "Highlight", mark: "HighlightMark" };
const isSpace = (code: number): boolean => code < 0 || code === 32 || code === 9 || code === 10;

/** What Obsidian adds to Markdown: `[[links]]`, `![[embeds]]`, `==marks==`, `#tags` and properties. */
const obsidian: MarkdownConfig = {
  defineNodes: ["Properties", "WikiLink", "WikiEmbed", "Highlight", "HighlightMark", "Tag"],
  parseBlock: [
    {
      name: "Properties",
      before: "HorizontalRule",
      parse(context, line) {
        // A line at the start can also be only a line.
        if (context.lineStart !== 0 || line.text.trimEnd() !== "---" || !/^([\w-][^:]*:|---\s*$)/.test(context.peekLine())) return false;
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

export function noteLanguage(): LanguageSupport {
  return markdown({ base: markdownLanguage, codeLanguages: languages, extensions: [obsidian], completeHTMLTags: false });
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
