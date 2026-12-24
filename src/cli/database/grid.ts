import { openConfirmDialog } from "../../bookmarkDialogs";
import { h } from "../../dom";
import { type MenuItem, openMenu } from "../menu";
import type { DatabaseApi, Rows } from "./api";
import type { Draft, DraftValue } from "./draft";

export interface Grid {
  element: HTMLElement;
  /** Shows rows. With a draft they can be changed. */
  show(rows: Rows | null, draft?: Draft | null): void;
  /** Draws the rows again after the draft was changed from outside, and stays where it is. */
  redraw(): void;
  /** Opens a cell for typing. */
  edit(row: number, column: number): void;
  /** While it is locked nothing can be changed, as that would be lost when other rows come. */
  lock(locked: boolean): void;
}

export interface GridOptions {
  /** Gets the column whose heading was clicked. */
  sort?(column: string): void;
  /** The draft was changed. */
  changed?(): void;
  /** Tells why something cannot be changed. */
  refused?(reason: string): void;
  /** Gets the first value of a row that was opened with a double-click or Enter. */
  open?(name: string): void;
}

const NEEDS_QUOTES = /[",\r\n]/;
/** What a spreadsheet would take for a formula, unless it is a plain number. */
const FORMULA = /^[=+\-@\t\r](?![\d.,]+(e[+-]?\d+)?$)/i;
/** So much of a long value is drawn; the rest would only make the page slow. */
const DRAWN = 300;
const HINT = 1000;

/** Rows as a file for spreadsheets. NULL becomes an empty field, and `'` keeps text from running as a formula. */
export function toCsv({ columns, rows }: Rows): string {
  const field = (value: string | null): string => {
    const text = value === null ? "" : FORMULA.test(value) ? `'${value}` : value;
    return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const line = (values: Array<string | null>): string => values.map(field).join(",");
  // Without the mark at the start, Excel shows Vietnamese as gibberish.
  return `\uFEFF${[columns.map((column) => column.name), ...rows].map(line).join("\r\n")}\r\n`;
}

/** Saves rows where the user says, after a warning when some values are not whole. */
export function exportCsv(
  api: DatabaseApi,
  host: HTMLElement,
  name: string,
  rows: Rows,
  say: (text: string) => void,
  fail: (thrown: unknown) => void,
): void {
  const save = async (): Promise<void> => {
    try {
      if (await api.saveCsv(`${name}.csv`, toCsv(rows))) say("Saved.");
    } catch (thrown) {
      fail(thrown);
    }
  };
  const { length } = rows.cut;
  if (!length) return void save();
  openConfirmDialog(host, {
    title: "Export incomplete values?",
    message: `${length} ${length === 1 ? "value is" : "values are"} only shown in part, and the file gets just that part.`,
    confirmLabel: "Export",
    confirm: save,
  });
}

/**
 * A text field turns every line end into `\n`. This puts the ones of `before` back wherever the user changed nothing,
 * and gives new lines the same.
 */
export function keepLineEnds(before: string, edited: string): string {
  if (!before.includes("\r")) return edited;
  const plain = before.replace(/\r\n?/g, "\n");
  const most = Math.min(plain.length, edited.length);
  let start = 0;
  while (start < most && plain[start] === edited[start]) start += 1;
  let end = 0;
  while (end < most - start && plain[plain.length - 1 - end] === edited[edited.length - 1 - end]) end += 1;
  /** Where the first `count` letters of `plain` end in `before`. */
  const place = (count: number): number => {
    let at = 0;
    for (let left = count; left > 0; left -= 1) at += before.startsWith("\r\n", at) ? 2 : 1;
    return at;
  };
  const middle = edited.slice(start, edited.length - end).replaceAll("\n", before.includes("\r\n") ? "\r\n" : "\n");
  return before.slice(0, place(start)) + middle + before.slice(place(plain.length - end));
}

/** A value on one line, and not all of a long one. */
const drawn = (value: string): string => {
  const line = value.slice(0, DRAWN + 1).replace(/\r\n?|\n/g, "↵");
  return value.length > DRAWN ? `${line.slice(0, DRAWN)}…` : line;
};

/** Shows rows; a cell or a row can be copied and, with a draft, changed. */
export function createGrid(host: HTMLElement, options: GridOptions = {}): Grid {
  const { sort, changed = () => {}, refused = () => {}, open } = options;
  let shown: Rows | null = null;
  let draft: Draft | null = null;
  let locked = false;
  let selected: HTMLTableCellElement | null = null;
  /** Ends typing; `keep` tells whether the text is taken over. */
  let finish: ((keep: boolean) => void) | null = null;
  const element = h("div", {
    class: "db-grid",
    testid: "db-grid",
    tabindex: "0",
    on: {
      click: (event) => select(event),
      dblclick: (event) => {
        const cell = select(event);
        if (cell) enter(cell);
      },
      contextmenu: (event) => {
        // The field in which the user types keeps the menu of the system.
        if ((event.target as Element).closest("textarea")) return;
        event.preventDefault();
        const cell = select(event);
        if (cell) openMenu(host, cell, itemsFor(cell), { x: event.clientX, y: event.clientY });
      },
      keydown: (event) => {
        if (!selected || finish) return;
        if (event.key === "Enter" && (draft || open)) {
          event.preventDefault();
          enter(selected);
        } else if (event.key.toLowerCase() === "c" && event.metaKey && !window.getSelection()?.toString()) {
          event.preventDefault();
          copy([valueOf(selected)], isCut(rowOf(selected), columnOf(selected)));
        }
      },
    },
  });

  const values = (): DraftValue[][] => draft?.rows ?? shown?.rows ?? [];
  const rowOf = (cell: HTMLTableCellElement): number => (cell.parentElement as HTMLTableRowElement).rowIndex - 1;
  // The first cell holds the number of the row.
  const columnOf = (cell: HTMLTableCellElement): number => cell.cellIndex - 1;
  const valueOf = (cell: HTMLTableCellElement): DraftValue => values()[rowOf(cell)][columnOf(cell)];
  const isCut = (row: number, column?: number): boolean =>
    shown!.cut.some((cell) => cell[0] === row && (column === undefined || cell[1] === column));
  function enter(cell: HTMLTableCellElement): void {
    if (open) open(values()[rowOf(cell)][0] ?? "");
    else edit(rowOf(cell), columnOf(cell));
  }
  function copy(copied: DraftValue[], cut: boolean): void {
    void navigator.clipboard.writeText(copied.map((value) => value ?? "NULL").join("\t"));
    if (cut) refused("Copied, but only the part that is shown.");
  }
  const cellAt = (row: number, column: number): HTMLTableCellElement | undefined =>
    element.querySelector("table")?.rows[row + 1]?.cells[column + 1];

  function select(event: MouseEvent): HTMLTableCellElement | null {
    const cell = (event.target as Element).closest("td");
    if (!cell) return null;
    mark(cell);
    return cell;
  }

  function mark(cell: HTMLTableCellElement | null): void {
    selected?.classList.remove("selected");
    selected = cell;
    cell?.classList.add("selected");
  }

  function itemsFor(cell: HTMLTableCellElement): MenuItem[] {
    const [row, column] = [rowOf(cell), columnOf(cell)];
    const items: MenuItem[] = [
      { label: "Copy value", testid: "copy-value", run: () => copy([valueOf(cell)], isCut(row, column)) },
      { label: "Copy row", testid: "copy-row", run: () => copy(values()[row], isCut(row)) },
    ];
    if (open) items.unshift({ label: "Open", testid: "open-row", run: () => enter(cell) });
    if (!draft || locked) return items;
    const current = draft;
    if (!current.isRemoved(row)) {
      items.push(
        { label: "Edit", testid: "edit-value", run: () => edit(row, column) },
        { label: "Set to NULL", testid: "set-null", run: () => put(row, column, null) },
        { label: "Set to empty text", testid: "set-empty", run: () => put(row, column, "") },
      );
    }
    items.push({
      label: current.isRemoved(row) ? "Keep row" : "Delete row",
      testid: "delete-row",
      run() {
        const reason = current.refusal(row);
        if (reason) return refused(reason);
        current.toggleRemoved(row);
        redraw();
        changed();
      },
    });
    return items;
  }

  /** Takes a value over, unless this cell cannot be changed. */
  function put(row: number, column: number, value: DraftValue): void {
    const reason = draft?.refusal(row, column);
    if (reason) return refused(reason);
    draft?.set(row, column, value);
    drawRow(row);
    mark(cellAt(row, column) ?? null);
    changed();
  }

  function edit(row: number, column: number): void {
    finish?.(true);
    const cell = cellAt(row, column);
    if (!cell || !draft || locked) return;
    const reason = draft.refusal(row, column);
    if (reason) return refused(reason);
    mark(cell);
    const before = draft.rows[row][column] ?? "";
    const input = h("textarea", {
      testid: "cell-input",
      rows: String(Math.min(8, before.split("\n").length)),
      spellcheck: "false",
      "aria-label": shown!.columns[column].name,
      on: {
        keydown: (event) => {
          // An input method ends a word with Enter too.
          if (event.isComposing) return;
          const next = event.key === "Tab" ? column + (event.shiftKey ? -1 : 1) : null;
          if (event.key === "Escape") finish?.(false);
          else if (next !== null || (event.key === "Enter" && !event.shiftKey)) finish?.(true);
          else return;
          event.preventDefault();
          event.stopPropagation();
          if (next !== null && cellAt(row, next) instanceof HTMLTableCellElement && next >= 0) edit(row, next);
          else element.focus();
        },
        blur: () => finish?.(true),
      },
    });
    input.value = before;
    // Not `before`: the field has already changed its line ends.
    const untouched = input.value;
    finish = (keep) => {
      finish = null;
      if (keep && input.value !== untouched) {
        put(row, column, input.value ? keepLineEnds(before, input.value) : draft?.emptied(row, column));
      } else {
        drawRow(row);
        mark(cellAt(row, column) ?? null);
      }
    };
    cell.classList.add("editing");
    cell.replaceChildren(input);
    input.focus();
    input.select();
  }

  function rowElement(row: DraftValue[], index: number): HTMLTableRowElement {
    return h(
      "tr",
      { class: draft?.isRemoved(index) ? "removed" : undefined },
      h("th", { scope: "row", text: String(index + 1) }),
      ...row.map((value, column) => {
        const state = draft?.state(index, column) ?? "";
        if (value == null) {
          return h("td", { class: `null ${state}`, text: value === null ? "NULL" : "default" });
        }
        const title = value.length > 40 ? value.slice(0, HINT) : null;
        return h("td", { class: state || undefined, text: drawn(value), title });
      }),
    );
  }

  const drawRow = (row: number): void => {
    element.querySelector("table")?.rows[row + 1]?.replaceWith(rowElement(values()[row], row));
  };

  function redraw(): void {
    finish?.(true);
    selected = null;
    element.querySelector("tbody")?.replaceChildren(...values().map(rowElement));
  }

  return {
    element,
    redraw,
    lock(next) {
      if (next === locked) return;
      finish?.(true);
      locked = next;
      // Scrolling and copying still work.
      element.classList.toggle("locked", locked);
    },
    edit(row, column) {
      cellAt(row, column)?.scrollIntoView?.({ block: "nearest" });
      edit(row, column);
    },
    show(rows, next = null) {
      finish = null;
      shown = rows;
      draft = next;
      selected = null;
      element.scrollTo?.(0, 0);
      if (!rows) return element.replaceChildren();
      const heading = rows.columns.map(({ name, type }) =>
        h(
          "th",
          { title: `${name}\n${type}` },
          sort
            ? h("button", { type: "button", testid: "db-sort", data: { id: name }, text: name, on: { click: () => sort(name) } })
            : name,
        ),
      );
      element.replaceChildren(
        h("table", {}, h("thead", {}, h("tr", {}, h("th", {}), ...heading)), h("tbody", {}, ...values().map(rowElement))),
      );
    },
  };
}
