import { h } from "../../dom";
import { openMenu } from "../menu";
import type { Rows } from "./api";

export interface Grid {
  element: HTMLElement;
  show(rows: Rows | null): void;
}

const NEEDS_QUOTES = /[",\r\n]/;

/** Rows as a file for spreadsheets. NULL becomes an empty field. */
export function toCsv({ columns, rows }: Rows): string {
  const line = (values: Array<string | null>): string =>
    values.map((value) => (NEEDS_QUOTES.test(value ?? "") ? `"${value!.replaceAll('"', '""')}"` : (value ?? ""))).join(",");
  // Without the mark at the start, Excel shows Vietnamese as gibberish.
  return `\uFEFF${[columns.map((column) => column.name), ...rows].map(line).join("\r\n")}\r\n`;
}

/** Shows rows; a cell or a row can be copied. `sort` gets the column whose heading was clicked. */
export function createGrid(host: HTMLElement, sort?: (column: string) => void): Grid {
  let shown: Rows | null = null;
  let selected: HTMLElement | null = null;
  const element = h("div", {
    class: "db-grid",
    testid: "db-grid",
    tabindex: "0",
    on: {
      click: (event) => select(event),
      contextmenu: (event) => {
        event.preventDefault();
        const cell = select(event);
        if (!cell) return;
        openMenu(
          host,
          cell,
          [
            { label: "Copy value", testid: "copy-value", run: () => copy([valueOf(cell)]) },
            { label: "Copy row", testid: "copy-row", run: () => copy(shown!.rows[rowOf(cell)]) },
          ],
          { x: event.clientX, y: event.clientY },
        );
      },
      keydown: (event) => {
        if (event.key.toLowerCase() !== "c" || !event.metaKey || !selected || window.getSelection()?.toString()) return;
        event.preventDefault();
        copy([valueOf(selected)]);
      },
    },
  });

  const rowOf = (cell: HTMLElement): number => (cell.parentElement as HTMLTableRowElement).rowIndex - 1;
  // The first cell holds the number of the row.
  const valueOf = (cell: HTMLElement): string | null =>
    shown!.rows[rowOf(cell)][(cell as HTMLTableCellElement).cellIndex - 1];
  const copy = (values: Array<string | null>): void =>
    void navigator.clipboard.writeText(values.map((value) => value ?? "NULL").join("\t"));

  function select(event: MouseEvent): HTMLElement | null {
    const cell = (event.target as Element).closest<HTMLElement>("td");
    if (!cell) return null;
    selected?.classList.remove("selected");
    selected = cell;
    cell.classList.add("selected");
    return cell;
  }

  return {
    element,
    show(rows) {
      shown = rows;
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
      const body = rows.rows.map((row, index) =>
        h(
          "tr",
          {},
          h("th", { scope: "row", text: String(index + 1) }),
          ...row.map((value) =>
            value === null
              ? h("td", { class: "null", text: "NULL" })
              : h("td", { text: value, title: value.length > 40 ? value : null }),
          ),
        ),
      );
      element.replaceChildren(
        h("table", {}, h("thead", {}, h("tr", {}, h("th", {}), ...heading)), h("tbody", {}, ...body)),
      );
    },
  };
}
