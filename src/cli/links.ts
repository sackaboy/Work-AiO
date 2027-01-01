import type { IBufferLine, ILink, Terminal } from "@xterm/xterm";

import type { CliApi, FoundFile, Names, Target } from "./api";

/** A row of a terminal. */
export interface Row {
  text: string;
  /** The column of each character, from 1: some take two columns, others share one. */
  columns: number[];
  /** The terminal ran out of room in the row above. */
  wrapped?: boolean;
}

/** A word in a row that may name a file or a class. */
export interface Word {
  start: number;
  end: number;
  /** What it may stand for, the longest first: agents break long paths over several rows. */
  texts: string[];
}

export interface PlaceInFile {
  path: string;
  line?: number;
  column?: number;
}

/** Where a word leads: to a page of the web, to an image, or to places in the project. */
export type Found = { url: string } | { image: FoundFile } | { name: string; places: PlaceInFile[] };

const WORD = /[^\s()[\]{}<>"'`“”‘’,;|│┃║*=]+/gu;
/** Around the text of a row, such as the frame of a box. */
const EDGE = /^[\s│┃║|⎿]*$/u;
/** A path goes on over this many rows at most, in each direction. */
const MAX_ROWS = 4;
const ADDRESS = /https?:\/\/(?:(?!\]\()[^\s<>"'`“”‘’│┃║|])+/giu;
/** An address goes on over this many rows at most, in each direction: some have a long token in them. */
const MAX_ADDRESS_ROWS = 20;
/** Agents leave up to this many columns free at the right when they break an address. */
const FREE_COLUMNS = 4;
/** Names are read again after this time: an agent adds files all the time. */
const NAMES_KEEP_MS = 10_000;

export const isImage = (path: string): boolean => /\.(?:png|jpe?g|gif|webp)$/i.test(path);

export function rowOf(line: IBufferLine | undefined): Row | null {
  if (!line) return null;
  let text = "";
  const columns: number[] = [];
  for (let x = 0; x < line.length; x += 1) {
    const cell = line.getCell(x);
    // The second half of a wide character.
    if (!cell || cell.getWidth() === 0) continue;
    const characters = cell.getChars() || " ";
    text += characters;
    for (let index = 0; index < characters.length; index += 1) columns.push(x + 1);
  }
  return { text, columns, wrapped: line.isWrapped };
}

/** How much of a row is before the space, and the frame, at its end. */
const endOf = (text: string): number => text.replace(/[\s│┃║|]+$/u, "").length;

/** Whether an address at the end of a row goes on in the row below it. */
function goesOn(row: Row | null, below: Row | null, width: number): below is Row {
  if (!row || !below) return false;
  if (below.wrapped) return true;
  const end = endOf(row.text);
  return end > 0 && row.columns[end - 1] >= width - FREE_COLUMNS && !/^[\s│┃║|⎿]*(?:https?:|$)/iu.test(below.text);
}

/** Without what the sentence around it has after it. */
function addressIn(text: string): string {
  const count = (character: string): number => text.split(character).length;
  const open = { ")": "(", "]": "[", "}": "{" }[text.at(-1)!];
  return (open ? count(text.at(-1)!) > count(open) : /[.,;:!?*…]$/u.test(text)) ? addressIn(text.slice(0, -1)) : text;
}

/** The web addresses in row `y` of a terminal with `width` columns, each with its part in that row. */
export function addressesAt(rowAt: (y: number) => Row | null, y: number, width: number): Array<{ start: number; end: number; url: string }> {
  let first = y;
  while (y - first < MAX_ADDRESS_ROWS && goesOn(rowAt(first - 1), rowAt(first), width)) first -= 1;
  let text = "";
  /** Where each character of `text` is. */
  const cells: Array<{ y: number; column: number }> = [];
  for (let at = first, row = rowAt(first); row; at += 1) {
    const below = rowAt(at + 1);
    const more = at - y < MAX_ADDRESS_ROWS && goesOn(row, below, width);
    const from = at === first || row.wrapped ? 0 : /^[\s│┃║|⎿]*/u.exec(row.text)![0].length;
    const to = more && !below.wrapped ? endOf(row.text) : row.text.length;
    text += row.text.slice(from, to);
    for (const column of row.columns.slice(from, to)) cells.push({ y: at, column });
    row = more ? below : null;
  }
  return Array.from(text.matchAll(ADDRESS)).flatMap(({ 0: match, index }) => {
    const url = addressIn(match);
    const here = cells.slice(index, index + url.length).filter((cell) => cell.y === y);
    return here.length ? [{ start: here[0].column, end: here[here.length - 1].column, url }] : [];
  });
}

function split(row: Row | null) {
  return Array.from(row?.text.matchAll(WORD) ?? [], (found) => {
    const end = found.index + found[0].length;
    return {
      text: found[0],
      start: found.index,
      end,
      first: EDGE.test(row!.text.slice(0, found.index)),
      last: EDGE.test(row!.text.slice(end)),
    };
  });
}

/** The words of row `y`. `rowAt` gets the rows around it. */
export function wordsAt(rowAt: (y: number) => Row | null, y: number): Word[] {
  const row = rowAt(y);
  return split(row).map((word) => {
    const before: string[] = [];
    for (let open = word.first; open && before.length < MAX_ROWS; ) {
      const above = split(rowAt(y - before.length - 1)).at(-1);
      if (!above?.last) break;
      before.unshift(above.text);
      open = above.first;
    }
    const after: string[] = [];
    for (let open = word.last; open && after.length < MAX_ROWS; ) {
      const below = split(rowAt(y + after.length + 1))[0];
      if (!below?.first) break;
      after.push(below.text);
      open = below.last;
    }
    const joined: string[] = [];
    for (let from = 0; from <= before.length; from += 1) {
      for (let to = 0; to <= after.length; to += 1) {
        const text = [...before.slice(from), word.text, ...after.slice(0, to)].join("");
        if (text !== word.text && text.includes("/")) joined.push(text);
      }
    }
    joined.sort((a, b) => b.length - a.length);
    return { start: row!.columns[word.start], end: row!.columns[word.end - 1], texts: [...joined, word.text] };
  });
}

/** Reads `src/a.ts:12:5`, `a.ts:12-20`, `a.ts#L12` and a line of grep. Nothing for a web address. */
export function placeIn(word: string): PlaceInFile | null {
  const text = word.replace(/^(?:file:\/\/|@|…)/u, "").replace(/[.:!?…]+$/u, "");
  if (!text || /^[a-z][\w+.-]*:\/\//i.test(text)) return null;
  const found = /^(.+?)(?::(\d+)(?::(\d+)(?![^:])|-\d+)?(?::.*)?|#L(\d+)(?:-L?\d+)?)?$/u.exec(text);
  if (!found) return null;
  const line = Number(found[2] ?? found[4]) || undefined;
  return { path: found[1], line, column: Number(found[3]) || undefined };
}

/** Finds out where a word leads. */
export function createFinder(api: CliApi, target: Target): (texts: string[]) => Promise<Found | null> {
  let kept: { names: Promise<Names>; time: number } | null = null;

  function names(): Promise<Names> {
    if (!kept || Date.now() - kept.time > NAMES_KEEP_MS) kept = { names: api.listNames(target), time: Date.now() };
    return kept.names;
  }

  return async (texts) => {
    const places = texts.flatMap((text) => placeIn(text) ?? []);
    const paths = places.filter(({ path }) => /[/.]/.test(path));
    const files = paths.length ? await api.findFiles(target, paths.map(({ path }) => path)) : [];
    for (const [index, file] of files.entries()) {
      if (file && isImage(file.path)) return { image: file };
      if (file?.inside) return { name: file.inside, places: [{ ...paths[index], path: file.inside }] };
    }
    if (!places.some(({ path }) => /\p{L}/u.test(path))) return null;
    const known = await names();
    for (const { path, line, column } of places) {
      // Agents shorten paths, and write only the name of a file.
      const end = path.replace(/^(?:\.{0,2}\/)+/, "");
      const same = known.files.filter((file) => file === end || file.endsWith(`/${end}`));
      if (end && same.length) return { name: end, places: same.map((file) => ({ path: file, line, column })) };
      if (path.includes("/")) continue;
      // `Shop` in `com.example.Shop`, `Shop.open` and `Shop::open`.
      for (const name of path.split(/[.:#]+/).reverse()) {
        const types = known.types.filter((type) => type.name === name);
        if (types.length) return { name, places: types.map((type) => ({ path: type.path, line: line ?? type.line })) };
      }
    }
    return null;
  };
}

/** Cmd+click on a word, or on a web address, opens where it leads. With Cmd held, such a word is underlined. */
export function linkWords(
  term: Terminal,
  find: (texts: string[]) => Promise<Found | null>,
  open: (found: Found) => void,
): { dispose(): void } {
  let held = false;
  /** The word under the pointer. */
  let over: { link: ILink; lookUp: () => Promise<Found | null>; found: Promise<Found | null> | null } | null = null;

  async function mark(): Promise<void> {
    const at = over;
    if (!at) return;
    // Nothing is looked up for a pointer that only passes by.
    if (held) at.found ??= at.lookUp();
    const found = await at.found;
    if (at !== over || !at.link.decorations) return;
    const shown = held && Boolean(found);
    at.link.decorations.underline = shown;
    at.link.decorations.pointerCursor = shown;
  }

  function hold(next: boolean): void {
    if (next === held) return;
    held = next;
    void mark();
  }
  const key = (event: KeyboardEvent): void => {
    if (event.key === "Meta") hold(event.type === "keydown");
  };
  const release = (): void => hold(false);
  window.addEventListener("keydown", key, true);
  window.addEventListener("keyup", key, true);
  // Cmd+Tab leaves the window, which then does not hear that Cmd was let go.
  window.addEventListener("blur", release);

  const provider = term.registerLinkProvider({
    provideLinks(y, callback) {
      const rowAt = (row: number): Row | null => rowOf(term.buffer.active.getLine(row - 1));
      const addresses = addressesAt(rowAt, y, term.cols);
      const words = wordsAt(rowAt, y).filter((word) => !addresses.some(({ start, end }) => word.start <= end && word.end >= start));
      callback(
        [
          ...addresses.map(({ start, end, url }) => ({ start, end, text: url, lookUp: async (): Promise<Found | null> => ({ url }) })),
          ...words.map(({ start, end, texts }) => ({ start, end, text: texts[texts.length - 1], lookUp: () => find(texts).catch(() => null) })),
        ].map(({ start, end, text, lookUp }): ILink => {
          const link: ILink = {
            range: { start: { x: start, y }, end: { x: end, y } },
            text,
            decorations: { underline: false, pointerCursor: false },
            hover(event) {
              held = event.metaKey;
              over = { link, lookUp, found: null };
              void mark();
            },
            leave() {
              if (over?.link === link) over = null;
            },
            activate(event) {
              if (!event.metaKey || event.button !== 0) return;
              const found = (over?.link === link && over.found) || lookUp();
              void found.then((place) => place && open(place));
            },
          };
          return link;
        }),
      );
    },
  });

  return {
    dispose() {
      provider.dispose();
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      window.removeEventListener("blur", release);
    },
  };
}
