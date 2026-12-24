import { errorMessage } from "../../api";
import { openDialog } from "../../dialog";
import { h } from "../../dom";
import type { DatabaseApi, DbSource, DetailPart } from "./api";

const ICONS: Record<string, string> = { columns: "column", keys: "key", "foreign keys": "key", indexes: "index" };

type Row = DetailPart["rows"][number];

/** Shows everything about a table: its parts on the left, the properties of the chosen one, and the DDL below. */
export function openDetailsDialog(
  host: HTMLElement,
  api: DatabaseApi,
  source: DbSource,
  schema: string,
  table: string,
  isView: boolean,
): void {
  const { connection, group, driver } = source;
  const tree = h("div", { class: "db-details-tree", testid: "db-details-tree" });
  const values = h("dl", { class: "db-details-values", testid: "db-details-values" });
  const main = h("div", { class: "db-details-main" }, h("p", { role: "status", text: "Reading…" }));
  const ddl = h("pre", { testid: "db-details-ddl", tabindex: "0", text: "Reading…" });

  function show(button: HTMLElement, properties: Array<[label: string, value: string | null]>): void {
    tree.querySelector("[aria-current]")?.removeAttribute("aria-current");
    button.setAttribute("aria-current", "true");
    values.replaceChildren(
      ...properties.flatMap(([label, value]) => [
        h("dt", { text: label }),
        value ? h("dd", { text: value }) : h("dd", { class: "none", text: "—" }),
      ]),
    );
    values.scrollTop = 0;
  }

  function item(icon: string, name: string | null, more: string | null, labels: string[], row: Row): HTMLElement {
    const button = h(
      "button",
      {
        type: "button",
        class: "db-details-item",
        testid: "db-details-item",
        on: { click: () => show(button, labels.map((label, index) => [label, row[index]])) },
      },
      h("span", { class: `db-icon ${icon}`, "aria-hidden": "true" }),
      h("span", { class: "db-name", text: name ?? "" }),
      h("span", { class: "db-more", text: more ?? "" }),
    );
    return button;
  }

  function section({ name, labels, rows, error }: DetailPart): HTMLElement {
    if (error) return h("p", { class: "db-error", text: `${name}: ${error}` });
    if (!rows.length) return h("p", { class: "db-details-none", text: name });
    const primary = labels.indexOf("Primary key");
    // The second value is only for the tree.
    const others = <T>(list: T[]): T[] => list.filter((_, index) => index !== 1);
    return h(
      "details",
      { open: true, testid: "db-details-part" },
      h("summary", {}, name, h("span", { class: "db-more", text: String(rows.length) })),
      ...rows.map((row) =>
        item(row[primary] === "yes" ? "key" : (ICONS[name] ?? "column"), row[0], row[1], others(labels), others(row)),
      ),
    );
  }

  async function read(): Promise<void> {
    try {
      const [about, ...parts] = await api.readDbDetails(connection, schema, table);
      const first = item(isView ? "view" : "table", table, schema, about.labels, about.rows[0]);
      tree.replaceChildren(first, ...parts.map(section));
      main.replaceChildren(tree, values);
      first.click();
    } catch (thrown) {
      main.replaceChildren(h("p", { class: "db-error", role: "alert", text: errorMessage(thrown) }));
    }
  }

  async function readDdl(): Promise<void> {
    ddl.textContent = await api.readDbDdl(connection, schema, table).catch(errorMessage);
  }

  openDialog(host, {
    title: `${table} · ${group.name} · ${connection.environment}`,
    body: h(
      "div",
      { class: "dialog-body db-details" },
      main,
      driver.has_ddl ? h("div", { class: "db-details-ddl" }, h("h3", { text: "DDL" }), ddl) : null,
    ),
    submitLabel: "Close",
    noCancel: true,
    onSubmit: async () => null,
  });
  void read();
  if (driver.has_ddl) void readDdl();
}
