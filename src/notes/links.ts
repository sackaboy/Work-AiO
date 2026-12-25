/** What links name, and where they lead. The same rules as in `notes/index.rs`. */

export interface LinkTarget {
  /** `Folder/Note`; empty for a place in the note itself. */
  target: string;
  /** A heading, or `^id` for a block. */
  anchor: string;
  label: string;
}

export const isNote = (path: string): boolean => /.\.md$/i.test(path);
export const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
/** The name of a note without its ending. */
export const titleOf = (path: string): string => (isNote(path) ? nameOf(path).slice(0, -3) : nameOf(path));
export const inFolder = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);

/** macOS keeps accents of a name as they were typed, composed or not. */
export const fold = (name: string): string => name.normalize("NFC").toLowerCase();

/** Reads what is between `[[` and `]]`. */
export function splitLink(text: string): LinkTarget {
  // In a table the sign before the label is escaped.
  const [, link, alias] = /^(.*?)(?:\\?\|(.*))?$/s.exec(text)!;
  const at = link.indexOf("#");
  const target = (at < 0 ? link : link.slice(0, at)).trim();
  const anchor = at < 0 ? "" : link.slice(at + 1).trim();
  const written = [target, anchor.replace(/#/g, " > ")].filter(Boolean).join(" > ");
  return { target, anchor, label: alias?.trim() || written };
}

/** `path` seen from `folder`, without `.` and `..`; nothing when it leads out. */
function joined(folder: string, path: string): string | null {
  const parts = folder.split("/").filter(Boolean);
  for (const part of path.split("/")) {
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

export type Resolve = (source: string, target: string, wiki: boolean) => string | null;

/** Finds files by what a link in `source` names. */
export function createResolver(files: string[]): Resolve {
  const byPath = new Map<string, string>();
  const byName = new Map<string, string[]>();
  for (const path of files) {
    byPath.set(fold(path), path);
    const name = fold(nameOf(path));
    byName.set(name, [...(byName.get(name) ?? []), path]);
  }
  return (source, target, wiki) => {
    if (!target) return byPath.get(fold(source)) ?? null;
    const relative = /^\.\.?\//.test(target);
    const places = [relative || !wiki ? joined(parentOf(source), target) : null, relative ? null : joined("", target)];
    for (const ending of [".md", ""]) {
      for (const place of places) {
        const path = place === null ? undefined : byPath.get(fold(place + ending));
        if (path) return path;
      }
    }
    const wanted = places[1];
    if (wanted === null) return null;
    for (const ending of [".md", ""]) {
      const end = fold(`/${wanted}${ending}`);
      const found = (byName.get(nameOf(end)) ?? []).filter((path) => fold(path).endsWith(end));
      const rank = (path: string): number[] => [
        parentOf(path) === parentOf(source) ? 0 : 1,
        path.split("/").length,
        path.length,
      ];
      found.sort((a, b) => {
        const [first, second] = [rank(a), rank(b)];
        const index = first.findIndex((value, at) => value !== second[at]);
        return index < 0 ? (a < b ? -1 : 1) : first[index] - second[index];
      });
      if (found.length) return found[0];
    }
    return null;
  };
}

/** What to write between `[[` and `]]`: the name when that is enough, or else the path. */
export function linkTo(resolve: Resolve, source: string, path: string): string {
  const name = titleOf(path);
  if (resolve(source, name, true) === path) return name;
  return isNote(path) ? path.slice(0, -3) : path;
}

/** Without the byte order mark that some programs begin a file with. */
export const withoutMark = (text: string): string => text.replace(/^\ufeff/, "");

/** Lines that are text: not code and not the properties at the start. Counted from 1. */
export function* proseLines(text: string): Generator<{ line: number; text: string }> {
  const lines = withoutMark(text).split(/\r?\n/);
  let from = 0;
  if (lines[0]?.trimEnd() === "---") {
    const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
    if (end > 0) from = end + 1;
  }
  let fence = "";
  let depth = 0;
  const quotes = (line: string): number => /^[\s>]*/.exec(line)![0].split(">").length - 1;
  // Text that is moved in is code after a blank line, but in a list it belongs to its item.
  let [afterBlank, inCode, inList] = [true, false, false];
  for (let index = from; index < lines.length; index += 1) {
    const line = lines[index];
    // Code in a quote ends with it.
    if (fence && quotes(line) < depth) [fence, afterBlank] = ["", true];
    if (fence) {
      const mark = /^[\s>]*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) {
        fence = "";
        afterBlank = true;
      }
      continue;
    }
    if (!line.trim()) afterBlank = true;
    else {
      const movedIn = /^ {0,3}(\t| {4})/.test(line);
      inCode = !inList && movedIn && (afterBlank || inCode);
      if (inCode) {
        afterBlank = false;
        continue;
      }
      if (/^[\s>]*([-*+]\s|\d{1,9}[.)]\s|\[\^)/.test(line)) inList = true;
      else if (afterBlank && !/^\s/.test(line)) inList = false;
      afterBlank = false;
    }
    // Code can begin right behind the mark of a list.
    const mark = /^(?:[\s>]|[-*+]\s|\d{1,9}[.)]\s)*(`{3,}(?!.*`)|~{3,})/.exec(line)?.[1];
    if (mark) [fence, depth] = [mark, quotes(line)];
    else yield { line: index + 1, text: line };
  }
}

export interface Heading {
  level: number;
  text: string;
  line: number;
}

/** A heading as it is read: without marks for bold text, code and links. */
export const plainHeading = (text: string): string =>
  text
    .replace(/!?\[\[([^\]]*)\]\]/g, (_, link: string) => splitLink(link).label)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|==|~~|`)/g, "")
    .trim();

export function headingsOf(text: string): Heading[] {
  const headings: Heading[] = [];
  for (const { line, text: content } of proseLines(text)) {
    const found = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(content);
    if (found) headings.push({ level: found[1].length, text: plainHeading(found[2]), line });
  }
  return headings;
}

/** Signs that a link leaves out of a heading do not count. */
const headingKey = (text: string): string => fold(plainHeading(text)).replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

/** The lines that `#Heading` or `#^block` means, the last one not included. */
export function sectionOf(text: string, anchor: string): { from: number; to: number } | null {
  const count = text.split("\n").length;
  if (anchor.startsWith("^")) {
    const id = anchor.toLowerCase();
    const lines = [...proseLines(text)];
    let at = lines.findIndex(({ text: line }) => new RegExp(`(^|\\s)\\^[\\w-]+\\s*$`).test(line) && line.trim().toLowerCase().endsWith(id));
    if (at < 0) return null;
    const to = lines[at].line + 1;
    // An id on a line of its own belongs to what is above it.
    if (lines[at].text.trim().toLowerCase() === id) {
      while (at > 0 && !lines[at - 1].text.trim()) at -= 1;
      while (at > 0 && lines[at - 1].text.trim()) at -= 1;
    } else if (!/^\s*([-*+]|\d+[.)])\s/.test(lines[at].text)) {
      while (at > 0 && lines[at - 1].text.trim() && lines[at - 1].line === lines[at].line - 1) at -= 1;
    }
    return { from: lines[at].line, to };
  }
  const headings = headingsOf(text);
  // `Part#Detail` goes down from one heading to another.
  const wanted = headingKey(anchor.split("#").pop()!);
  const index = headings.findIndex((heading) => headingKey(heading.text) === wanted);
  if (index < 0) return null;
  const next = headings.slice(index + 1).find((heading) => heading.level <= headings[index].level);
  return { from: headings[index].line, to: next?.line ?? count + 1 };
}
