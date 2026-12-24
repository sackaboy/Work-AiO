import { h } from "../../dom";
import { type MenuItem, openMenu } from "../menu";
import type { Rows } from "./api";
import type { Draft, DraftValue } from "./draft";

export interface Grid {
  element: HTMLElement;
  /** Shows rows. With a draft they can be changed. */
  show(rows: Rows | null, draft?: Draft | null): void;
  /** Draws the rows again after the draft was changed from outside, and stays where it is. */
  redraw(): void;
  /** Opens a cell for typing. */
  edit(row: number, column: number): void;
}

export interface GridOptions {
  /** Gets the column whose heading was clicked. */
  sort?(column: string): void;
  /** The draft was changed. */
  changed?(): void;
  /** Tells why something cannot be changed. */
  refused?(reason: string): void;
}

const NEEDS_QUOTES = /[",\r\n]/;

/** Rows as a file for spreadsheets. NULL becomes an empty field. */
export function toCsv({ columns, rows }: Rows): string {
  const line = (values: Array<string | null>): string =>
    values.map((value) => (NEEDS_QUOTES.test(value ?? "") ? `"${value!.replaceAll('"', '""')}"` : (value ?? ""))).join(",");
  // Without the mark at the start, Excel shows Vietnamese as gibberish.
  return `\uFEFF${[columns.map((column) => column.name), ...rows].map(line).join("\r\n")}\r\n`;
}

/** Shows rows; a cell or a row can be copied and, with a draft, changed. */
export function createGrid(host: HTMLElement, options: GridOptions = {}): Grid {
  const { sort, changed = () => {}, refused = () => {} } = options;
  let shown: Rows | null = null;
  let draft: Draft | null = null;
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
        if (cell && draft) edit(rowOf(cell), columnOf(cell));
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
        if (event.key === "Enter" && draft) {
          event.preventDefault();
          edit(rowOf(selected), columnOf(selected));
        } else if (event.key.toLowerCase() === "c" && event.metaKey && !window.getSelection()?.toString()) {
          event.preventDefault();
          copy([valueOf(selected)]);
        }
      },
    },
  });

  const values = (): DraftValue[][] => draft?.rows ?? shown?.rows ?? [];
  const rowOf = (cell: HTMLTableCellElement): number => (cell.parentElement as HTMLTableRowElement).rowIndex - 1;
  // The first cell holds the number of the row.
  const columnOf = (cell: HTMLTableCellElement): number => cell.cellIndex - 1;
  const valueOf = (cell: HTMLTableCellElement): DraftValue => values()[rowOf(cell)][columnOf(cell)];
  const copy = (copied: DraftValue[]): void =>
    void navigator.clipboard.writeText(copied.map((value) => value ?? "NULL").join("\t"));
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
      { label: "Copy value", testid: "copy-value", run: () => copy([valueOf(cell)]) },
      { label: "Copy row", testid: "copy-row", run: () => copy(values()[row]) },
    ];
    if (!draft) return items;
    const current = draft;
    if (!current.isRemoved(row)) {
      items.push(
        { label: "Edit", testid: "edit-value", run: () => edit(row, column) },
        { label: "Set to NULL", testid: "set-null", run: () => put(row, column, null) },
      );
    }
    items.push({
      label: current.isRemoved(row) ? "Keep row" : "Delete row",
      testid: "delete-row",
      run() {
        current.toggleRemoved(row);
        redraw();
        changed();
      },
    });
    return items;
  }

  /** Takes a value over, unless this cell cannot be changed. */
  function put(row: number, column: number, value: string | null): void {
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
    if (!cell || !draft) return;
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
    finish = (keep) => {
      finish = null;
      // Untouched, an empty field stays NULL or the default.
      if (keep && input.value !== before) put(row, column, input.value);
      else {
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
        return h("td", { class: state || undefined, text: value, title: value.length > 40 ? value : null });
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
