import type { Change, NamedValue, Rows, TableDetails } from "./api";

/** Undefined is left to the server, which fills in the default. */
export type DraftValue = string | null | undefined;

/** The columns that tell each row from all others, or null when the table has none. */
export function rowKey({ columns, indexes }: TableDetails): string[] | null {
  const primary = columns.filter((column) => column.key).map((column) => column.name);
  if (primary.length) return primary;
  // With NULL in it, a unique index lets several rows be the same.
  const required = new Set(columns.filter((column) => !column.nullable).map((column) => column.name));
  const unique = indexes.find(
    (index) => index.unique && index.columns.length > 0 && index.columns.every((name) => required.has(name)),
  );
  return unique?.columns ?? null;
}

export interface Draft {
  /** The rows of the page as changed so far, with new ones at the end. */
  readonly rows: DraftValue[][];
  set(row: number, column: number, value: DraftValue): void;
  /** What a cell holds when the user leaves it empty: nothing was typed into NULL or a default. */
  emptied(row: number, column: number): DraftValue;
  /** Returns the number of the new row. */
  add(): number;
  /** Marks a row to be deleted, or takes that back. A new row just goes. */
  toggleRemoved(row: number): void;
  /** What is different about a cell. */
  state(row: number, column: number): "added" | "removed" | "changed" | "";
  isRemoved(row: number): boolean;
  /** Why a cell cannot be changed or, without a column, why the row cannot be deleted. */
  refusal(row: number, column?: number): string | null;
  changes(): Change[];
}

/** Changes to a page of a table that are not submitted yet. */
export function createDraft(page: Rows, key: string[]): Draft {
  const names = page.columns.map((column) => column.name);
  const rows: DraftValue[][] = page.rows.map((row) => [...row]);
  const removed = new Set<number>();
  const cut = new Map(page.cut.map(([row, column, fingerprint]) => [`${row}/${column}`, fingerprint]));
  const isCut = (row: number, column: number): boolean => cut.has(`${row}/${column}`);
  const isNew = (row: number): boolean => row >= page.rows.length;
  const isChanged = (row: number, column: number): boolean =>
    !isNew(row) && rows[row][column] !== page.rows[row][column];

  const all = names.map((_, column) => column);
  /** What the page showed, for these columns. */
  const shown = (row: number, columns: number[]): NamedValue[] =>
    columns.map((column) => [names[column], page.rows[row][column]]);
  const keyColumns = key.map((name) => names.indexOf(name));
  const keyOf = (row: number): NamedValue[] => shown(row, keyColumns);
  const labelOf = (row: number): string => `Row ${row + 1}`;

  function updateOf(row: number): Change[] {
    const columns = all.filter((column) => isChanged(row, column));
    if (!columns.length) return [];
    const set = columns.map((column): NamedValue => [names[column], rows[row][column] ?? null]);
    return [{ type: "update", label: labelOf(row), key: keyOf(row), old: shown(row, columns), set }];
  }

  function deleteOf(row: number): Change {
    const old = shown(
      row,
      all.filter((column) => !isCut(row, column)),
    );
    const parts = all.filter((column) => isCut(row, column));
    const fingerprints = parts.map((column): NamedValue => [names[column], cut.get(`${row}/${column}`)!]);
    return { type: "delete", label: labelOf(row), key: keyOf(row), old, cut: fingerprints };
  }

  function insertOf(row: number): Change {
    const set = all.flatMap((column): NamedValue[] => {
      const value = rows[row][column];
      return value === undefined ? [] : [[names[column], value]];
    });
    return { type: "insert", label: labelOf(row), set };
  }

  return {
    rows,
    set(row, column, value) {
      rows[row][column] = value;
    },
    add: () => rows.push(names.map(() => undefined)) - 1,
    toggleRemoved(row) {
      if (isNew(row)) rows.splice(row, 1);
      else if (!removed.delete(row)) removed.add(row);
    },
    state(row, column) {
      if (isNew(row)) return "added";
      return removed.has(row) ? "removed" : isChanged(row, column) ? "changed" : "";
    },
    isRemoved: (row) => removed.has(row),
    emptied: (row, column) => (isNew(row) ? undefined : page.rows[row][column] === null ? null : ""),
    refusal(row, column) {
      if (keyColumns.some((item) => isCut(row, item))) {
        return "Only a part of the key of this row is shown, so the row cannot be changed here.";
      }
      if (column === undefined) return null;
      if (removed.has(row)) return "This row is going to be deleted.";
      return isCut(row, column) ? "Only a part of this value is shown, so it cannot be changed here." : null;
    },
    changes() {
      const numbers = [...rows.keys()];
      const [old, added] = [numbers.filter((row) => !isNew(row)), numbers.filter(isNew)];
      // Rows that go make room for new ones with the same key.
      return [
        ...old.filter((row) => removed.has(row)).map(deleteOf),
        ...old.filter((row) => !removed.has(row)).flatMap(updateOf),
        ...added.map(insertOf),
      ];
    },
  };
}
