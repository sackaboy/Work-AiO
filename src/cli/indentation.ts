import { indentLess, indentMore } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { countColumn, EditorSelection, EditorState, type Extension, type StateCommand } from "@codemirror/state";
import { keymap } from "@codemirror/view";

import type { CliApi, Target } from "./api";
import { followsFiles, indentsFor, usesEditorConfig } from "./codeStyle";

export interface Indentation {
  /** Lines go in by tab characters, not by spaces. */
  tabs: boolean;
  /** How many columns one level is wide. */
  size: number;
}

const TAB_WIDTH = 4;
/** How many files of a project are read to find out what is usual there. */
const MAX_FILES = 10;
/** Of languages that a code style says nothing about. */
const WITH_TABS = /(\.mk|(^|\/)(GNU)?makefile)$/i;
const WITH_FOUR = /\.(groovy|gradle|scala|rs|c|h|cc|cpp|hpp|cs|m|mm|swift|php|pl)$/i;

function usualFor(path: string): Indentation {
  const style = indentsFor(path);
  if (style) return { tabs: style.tabs, size: style.tabs ? style.tabWidth : style.size };
  return WITH_TABS.test(path) ? { tabs: true, size: TAB_WIDTH } : { tabs: false, size: WITH_FOUR.test(path) ? 4 : 2 };
}

/** What was counted most often. Of those with the same count it is the smallest. */
function mostOf(counts: Map<number, number>): number | null {
  const [first] = [...counts].sort(([a, times], [b, others]) => others - times || a - b);
  return first?.[0] ?? null;
}

function count(counts: Map<number, number>, key: number): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/** How the lines of `text` go in, or null when none does. */
export function indentationOf(text: string): Indentation | null {
  /** How often a line is this much further in than the one it belongs to. 0 is for tabs. */
  const steps = new Map<number, number>();
  /** The columns of the lines that the current one is in. */
  let outer = [0];
  let previous = 0;
  for (const line of text.split(/\r\n?|\n/)) {
    const column = line.search(/\S/);
    if (column < 0) continue;
    if (line[0] === "\t") {
      count(steps, 0);
      continue;
    }
    // The inner lines of a comment are one further in. Lines next to each other count once.
    if (column === previous || (column % 2 === 1 && line[column] === "*")) continue;
    previous = column;
    outer = outer.filter((start) => start < column);
    const step = column - (outer.at(-1) ?? 0);
    // Others are of lines that are aligned with something.
    if ([2, 3, 4, 8].includes(step)) count(steps, step);
    outer.push(column);
  }
  // Lines that go on are often two levels further in.
  if (steps.has(4)) steps.delete(8);
  const size = mostOf(steps);
  return size === null ? null : { tabs: size === 0, size: size || TAB_WIDTH };
}

/** The names that a section of an `.editorconfig` is about, as in `*.{ts,tsx}`. */
function patternOf(glob: string): RegExp | null {
  let depth = 0;
  const source = glob.replace(/^\//, "").replace(/\\.|\*\*\/|\*\*|\[!?[^\]/]+\]|[^]/g, (part) => {
    if (part === "**/") return "(?:.*/)?";
    if (part === "**") return ".*";
    if (part === "*") return "[^/]*";
    if (part === "?") return "[^/]";
    if (part === "{") return (depth += 1), "(?:";
    if (part === "}" && depth) return (depth -= 1), ")";
    if (part === "," && depth) return "|";
    if (part.length > 2) return part.replace(/^\[!/, "[^");
    return part.at(-1)!.replace(/[^\w\s]/, "\\$&");
  });
  try {
    // Without a slash it is about files in all folders.
    return new RegExp(`^${glob.includes("/") ? "" : "(?:.*/)?"}${source}$`);
  } catch {
    return null;
  }
}

/** What the `.editorconfig` files, from the outermost folder to the closest, say about the file at `path`. */
export function configured(files: { folder: string; text: string }[], path: string): Partial<Indentation> {
  let values: Record<string, string> = {};
  for (const { folder, text } of files) {
    const inside = folder ? path.slice(folder.length + 1) : path;
    /** Null before the first section. */
    let applies: boolean | null = null;
    for (const line of text.split(/\r\n?|\n/).map((item) => item.trim())) {
      if (/^[#;]/.test(line)) continue;
      const section = /^\[(.+)\]$/.exec(line);
      if (section) {
        applies = patternOf(section[1])?.test(inside) ?? false;
        continue;
      }
      const [, key, value] = /^([^=]+?)\s*=\s*(.*)$/.exec(line.toLowerCase()) ?? [];
      if (applies) values[key] = value;
      else if (applies === null && key === "root" && value === "true") values = {};
    }
  }
  const { indent_style: style, indent_size: size, tab_width: width } = values;
  const tabs = style === "tab" || (style !== "space" && size === "tab");
  const columns = [tabs ? width : size, tabs ? size : width].map(Number).find((value) => value > 0 && value <= 16);
  return {
    ...(tabs || style === "space" ? { tabs } : {}),
    ...(columns ? { size: columns } : {}),
  };
}

/** How many folders both are in, from the top. */
function sharedFolders(one: string, other: string): number {
  const [a, b] = [one, other].map((path) => path.split("/").slice(0, -1));
  const different = a.findIndex((name, index) => name !== b[index]);
  return different < 0 ? a.length : different;
}

/** What is usual in the files of the same kind that are closest to `path`. */
async function usualIn(api: CliApi, target: Target, path: string): Promise<Indentation | null> {
  const kind = /[^/.]*$/.exec(path)![0];
  const { files } = await api.listNames(target);
  const closest = files
    .filter((file) => file !== path && file.endsWith(`.${kind}`))
    .map((file) => ({ file, shared: sharedFolders(path, file) }))
    .sort((a, b) => b.shared - a.shared)
    .slice(0, MAX_FILES);
  const texts = await Promise.all(closest.map(({ file }) => api.readFile(target, file).catch(() => null)));
  const found = new Map<number, number>();
  for (const file of texts) {
    const indentation = file && indentationOf(file.text);
    if (indentation) count(found, indentation.tabs ? 0 : indentation.size);
  }
  const size = mostOf(found);
  return size === null ? null : { tabs: size === 0, size: size || TAB_WIDTH };
}

/** What the `.editorconfig` files of a project say about a file. */
async function configuredIn(api: CliApi, target: Target, path: string): Promise<Partial<Indentation>> {
  const names = path.split("/").slice(0, -1);
  const folders = ["", ...names.map((_name, index) => names.slice(0, index + 1).join("/"))];
  const configs = await Promise.all(
    folders.map((folder) =>
      api.readFile(target, `${folder && `${folder}/`}.editorconfig`).then(
        (file) => ({ folder, text: file.text }),
        // Most folders have none.
        () => null,
      ),
    ),
  );
  return configured(configs.filter((config) => config !== null), path);
}

/** What the project wants for a file, else what the file has, else what files like it have, else the code style. */
export async function indentationFor(api: CliApi, target: Target, path: string, text: string): Promise<Indentation> {
  const wanted = usesEditorConfig() ? await configuredIn(api, target, path) : {};
  if (wanted.tabs !== undefined && wanted.size) return { tabs: wanted.tabs, size: wanted.size };
  const found = followsFiles() ? (indentationOf(text) ?? (await usualIn(api, target, path).catch(() => null))) : null;
  const usual = found ?? usualFor(path);
  return { ...usual, ...wanted };
}

/** Makes new lines and the Tab key go by `indentation`. */
export const indentWith = ({ tabs, size }: Indentation): Extension => [
  EditorState.tabSize.of(size),
  indentUnit.of(tabs ? "\t" : " ".repeat(size)),
];

/** Up to the next stop, or one level more for the selected lines. */
const indent: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  if (state.selection.ranges.some((range) => !range.empty)) return indentMore({ state, dispatch });
  const unit = state.facet(indentUnit);
  const change = state.changeByRange(({ from }) => {
    const line = state.doc.lineAt(from);
    const column = countColumn(line.text, state.tabSize, from - line.from);
    const insert = unit === "\t" ? unit : " ".repeat(unit.length - (column % unit.length));
    return { changes: { from, insert }, range: EditorSelection.cursor(from + insert.length) };
  });
  dispatch(state.update(change, { scrollIntoView: true, userEvent: "input.indent" }));
  return true;
};

export const tabKey: Extension = keymap.of([{ key: "Tab", run: indent, shift: indentLess }]);
