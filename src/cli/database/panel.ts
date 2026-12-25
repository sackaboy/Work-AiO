import { errorMessage } from "../../api";
import { openConfirmDialog } from "../../bookmarkDialogs";
import { findByFocusKey, focusKey, h } from "../../dom";
import type { Target } from "../api";
import { type MenuItem, openMenu } from "../menu";
import type { SidePanel } from "../panel";
import { reorder } from "../reorder";
import { plain } from "../spaces";
import {
  canWrite,
  type DatabaseApi,
  type DbConnection,
  type DbGroup,
  type DbSource,
  type DbTable,
  type Driver,
  type Schemas,
  schemaLabel,
  type TableDetails,
  tableLabel,
} from "./api";
import { openDetailsDialog } from "./details";
import { openConnectionDialog, openDriversDialog, openGroupDialog } from "./dialogs";

const FOLDED_KEY = "carson-cli.databases";

/** Opens the tabs that belong to the panel. */
export interface DatabaseTabs {
  openTable(source: DbSource, schema: string, table: string, view: "rows" | "ddl"): void;
  openConsole(source: DbSource): void;
  /**
   * Does `work`, but asks first when tabs of these connections have changes that it would lose. `action` names it.
   * Changes to rows are only in the tab, so they outlast a connection that is closed.
   */
  unlessChanged(ids: number[], action: string, consolesOnly: boolean, work: () => void): Promise<void>;
  /** Starts the tabs of changed connections anew, so that they show and use what is stored now. */
  renew(sources: DbSource[]): void;
  close(ids: number[]): void;
  /** The connection was closed; its tabs stay. */
  disconnected(id: number): void;
}

/** A branch of the tree that is read when it is opened. */
interface Branch<T> {
  value?: T;
  error?: string;
}

/** Tells which database and which environment a tab works on, and whether it can change data. */
export function renderSource(source: DbSource): HTMLElement {
  const { group, connection, driver } = source;
  const writable = canWrite(source);
  const address = `${connection.host}:${connection.port}${connection.database ? `/${connection.database}` : ""}`;
  const about = `${driver.name} · ${address}`;
  return h(
    "div",
    { class: "db-source", testid: "db-source", title: `${group.name} · ${connection.environment}\n${about}` },
    h("span", { class: "db-address", text: about }),
    h("span", { class: "db-access", text: writable ? "Can change data" : "Read-only" }),
    h("strong", {
      class: `db-place${writable ? " writable" : ""}`,
      testid: "db-place",
      text: `${group.name} · ${connection.environment}`,
    }),
  );
}

/** Databases as groups that hold a connection for each environment. A connection opens into schemas and tables. */
export function createDatabasePanel(api: DatabaseApi, host: HTMLElement, tabs: DatabaseTabs): SidePanel {
  let target: Target | null = null;
  let open = false;
  let groups: DbGroup[] | null = null;
  let drivers: Driver[] = [];
  let error: string | null = null;
  let selected: string | null = null;
  /** Drawing again would take away what the user drags. */
  let dragging = false;
  let turn = 0;
  /** Groups that the user closed. */
  const folded = new Set<number>(JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "[]") as number[]);
  /** Opened connections, schemas and tables, by the keys below. */
  const expanded = new Set<string>();
  const schemas = new Map<string, Branch<Schemas>>();
  const tables = new Map<string, Branch<DbTable[]>>();
  const details = new Map<string, Branch<TableDetails>>();

  const keyOf = (connection: number, ...names: string[]): string => JSON.stringify([connection, ...names]);

  const search = h("input", {
    type: "search",
    class: "space-search",
    testid: "db-search",
    placeholder: "Filter tables",
    "aria-label": "Filter tables",
    autocomplete: "off",
    spellcheck: "false",
    on: { input: () => render() },
  });
  const list = h("div", { class: "db-groups" });
  const note = h("p", { class: "changes-note", testid: "db-note" });
  const element = h(
    "section",
    { class: "side-view", "aria-label": "Databases", testid: "databases", hidden: true },
    h(
      "div",
      { class: "changes-heading" },
      h("span", { text: "Databases" }),
      h(
        "div",
        { class: "db-buttons" },
        h("button", {
          type: "button",
          class: "icon-button",
          testid: "db-add-group",
          title: "New DB group",
          "aria-label": "New DB group",
          text: "＋",
          on: { click: () => editGroup(null) },
        }),
        h("button", {
          type: "button",
          class: "icon-button",
          testid: "db-drivers",
          title: "Download or remove database drivers",
          text: "Drivers",
          on: { click: () => openDriversDialog(host, api, drivers) },
        }),
      ),
    ),
    h("div", { class: "db-search" }, search),
    h("div", { class: "side-list" }, note, list),
  );

  const sourceOf = (group: DbGroup, connection: DbConnection): DbSource | null => {
    const driver = drivers.find((item) => item.engine === group.engine);
    return driver ? { group, connection, driver } : null;
  };

  /** Reads a branch once; `again` reads it anew. */
  async function read<T>(branches: Map<string, Branch<T>>, key: string, load: () => Promise<T>): Promise<void> {
    if (branches.has(key)) return;
    const branch: Branch<T> = {};
    branches.set(key, branch);
    render();
    try {
      branch.value = await load();
    } catch (thrown) {
      branch.error = errorMessage(thrown);
    }
    // It may have been forgotten meanwhile, such as by a refresh.
    if (branches.get(key) === branch) render();
  }

  function forget(connection: number): void {
    const prefix = `[${connection}`;
    const mine = (key: string): boolean => key === `${prefix}]` || key.startsWith(`${prefix},`);
    for (const branches of [schemas, tables, details]) {
      for (const key of [...branches.keys()]) if (mine(key)) branches.delete(key);
    }
  }

  async function openConnection(connection: DbConnection): Promise<void> {
    const key = keyOf(connection.id);
    expanded.add(key);
    await read(schemas, key, () => api.listDbSchemas(connection.id));
    const current = schemas.get(key)?.value?.current;
    if (current) await openSchema(connection, current);
    // What was open before a refresh.
    for (const name of schemas.get(key)?.value?.names ?? []) {
      if (name !== current && expanded.has(keyOf(connection.id, name))) void openSchema(connection, name);
    }
  }

  async function openSchema(connection: DbConnection, schema: string): Promise<void> {
    const key = keyOf(connection.id, schema);
    expanded.add(key);
    await read(tables, key, () => api.listDbTables(connection.id, schema));
    for (const { name } of tables.get(key)?.value ?? []) {
      if (expanded.has(keyOf(connection.id, schema, name))) void openDetails(connection, schema, name);
    }
  }

  async function openDetails(connection: DbConnection, schema: string, table: string): Promise<void> {
    const key = keyOf(connection.id, schema, table);
    expanded.add(key);
    await read(details, key, () => api.readDbTable(connection.id, schema, table));
  }

  /** Closes a branch, or opens it. What failed is tried again. */
  function toggle(key: string, branches: Map<string, Branch<unknown>>, openIt: () => Promise<void>): void {
    if (expanded.delete(key)) return render();
    if (branches.get(key)?.error) branches.delete(key);
    void openIt();
    render();
  }

  function foldGroup(group: DbGroup): void {
    if (!folded.delete(group.id)) folded.add(group.id);
    localStorage.setItem(FOLDED_KEY, JSON.stringify([...folded]));
    render();
  }

  const attempt = (work: () => Promise<unknown>) => async (): Promise<void> => {
    let failure: string | null = null;
    try {
      await work();
    } catch (thrown) {
      failure = errorMessage(thrown);
    }
    render();
    await load();
    if (failure === null) return;
    error = failure;
    render();
  };

  /** Shows the new order at once, not only when it is saved. */
  const drag = <T extends { id: number }>(items: T[], save: (order: number[]) => Promise<void>) =>
    (press: PointerEvent): void =>
      reorder(press, (press.currentTarget as HTMLElement).parentElement!, {
        axis: "y",
        start: () => (dragging = true),
        end(order) {
          dragging = false;
          if (order) {
            const ids = order.map(Number);
            items.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
            void attempt(() => save(ids))();
          }
          render();
        },
      });

  function editGroup(group: DbGroup | null): void {
    if (!target) return;
    const project = target;
    const ids = group?.connections.map(({ id }) => id) ?? [];
    void tabs.unlessChanged(ids, "Editing the DB group", false, () =>
      openGroupDialog(host, api, project, drivers, group, async () => {
        ids.forEach(forget);
        await renew(ids);
      }),
    );
  }

  /** Reads everything again, and lets the tabs of these connections begin anew. */
  async function renew(ids: number[]): Promise<void> {
    await load();
    const all = (groups ?? []).flatMap((group) => group.connections.map((connection) => sourceOf(group, connection)));
    tabs.renew(all.filter((source) => source !== null && ids.includes(source.connection.id)) as DbSource[]);
  }

  function editConnection(group: DbGroup, connection: DbConnection | null): void {
    const driver = drivers.find((item) => item.engine === group.engine);
    if (!driver) return;
    const open = (): void =>
      openConnectionDialog(host, api, group, driver, connection, async (id) => {
        folded.delete(group.id);
        forget(id);
        expanded.delete(keyOf(id));
        await renew([id]);
      });
    if (connection) void tabs.unlessChanged([connection.id], "Editing the connection", false, open);
    else open();
  }

  function groupMenu(group: DbGroup, anchor: HTMLElement, point?: { x: number; y: number }): void {
    const { length } = group.connections;
    openMenu(
      host,
      anchor,
      [
        { label: "New connection…", testid: "db-add-connection", run: () => editConnection(group, null) },
        { label: "Edit…", testid: "db-edit", run: () => editGroup(group) },
        {
          label: "Remove…",
          testid: "db-remove",
          run: () =>
            openConfirmDialog(host, {
              title: "Remove DB group?",
              message: `Remove “${group.name}”${length ? ` and its ${length} ${length === 1 ? "connection" : "connections"}` : ""} from Work-AiO, with the stored passwords? Its tabs are closed, and changes in them that are not saved are lost. The databases themselves are not touched.`,
              confirmLabel: "Remove",
              confirm: async () => {
                await api.removeDbGroup(group.id);
                tabs.close(group.connections.map(({ id }) => id));
                await load();
              },
            }),
        },
      ],
      point,
    );
  }

  function connectionMenu(source: DbSource, anchor: HTMLElement, point?: { x: number; y: number }): void {
    const { group, connection } = source;
    const key = keyOf(connection.id);
    const items: MenuItem[] = [
      { label: "Open console", testid: "db-console", run: () => tabs.openConsole(source) },
      {
        label: schemas.has(key) ? "Refresh" : "Connect",
        testid: "db-refresh",
        run: () => {
          forget(connection.id);
          void openConnection(connection);
        },
      },
    ];
    if (schemas.has(key)) {
      items.push({
        label: "Disconnect",
        testid: "db-disconnect",
        run: () => {
          const work = attempt(async () => {
            forget(connection.id);
            expanded.delete(key);
            await api.disconnectDb(connection.id);
            tabs.disconnected(connection.id);
          });
          void tabs.unlessChanged([connection.id], "Disconnecting", true, () => void work());
        },
      });
    }
    items.push(
      { label: "Edit…", testid: "db-edit", run: () => editConnection(group, connection) },
      {
        label: "Remove…",
        testid: "db-remove",
        run: () =>
          openConfirmDialog(host, {
            title: "Remove connection?",
            message: `Remove “${connection.environment}” of ${group.name} from Work-AiO, with its stored password? Its tabs are closed, and changes in them that are not saved are lost. The database itself is not touched.`,
            confirmLabel: "Remove",
            confirm: async () => {
              await api.removeDbConnection(connection.id);
              tabs.close([connection.id]);
              forget(connection.id);
              await load();
            },
          }),
      },
    );
    openMenu(host, anchor, items, point);
  }

  /** A row of the tree. */
  function row(
    options: {
      id: string;
      testid: string;
      depth: number;
      /** Nothing when there is nothing below. */
      open?: boolean;
      icon: string;
      name: string;
      more?: string;
      title?: string;
      click(event: MouseEvent): void;
      menu?(anchor: HTMLElement, point: { x: number; y: number }): void;
    },
  ): HTMLElement {
    const { id, menu } = options;
    return h(
      "button",
      {
        type: "button",
        class: `change file-row${id === selected ? " active" : ""}`,
        testid: options.testid,
        data: { id },
        "aria-expanded": options.open === undefined ? null : String(options.open),
        style: `padding-left: ${8 + options.depth * 14}px`,
        title: options.title,
        on: {
          click: (event) => {
            selected = id;
            options.click(event);
          },
          contextmenu: (event) => {
            event.preventDefault();
            menu?.(event.currentTarget as HTMLElement, { x: event.clientX, y: event.clientY });
          },
        },
      },
      h("span", { class: "file-arrow", text: options.open === undefined ? "" : options.open ? "▾" : "▸" }),
      h("span", { class: `db-icon ${options.icon}`, "aria-hidden": "true" }),
      h("span", { class: "db-name", text: options.name }),
      options.more ? h("span", { class: "db-more", text: options.more }) : null,
    );
  }

  const noteRow = (depth: number, text: string, failed = false): HTMLElement =>
    h("p", {
      class: `changes-note${failed ? " db-error" : ""}`,
      testid: failed ? "db-branch-error" : "db-branch-note",
      style: `padding-left: ${22 + depth * 14}px`,
      text,
    });

  /** What is below an opened row, or why it is not there. */
  function below<T>(branch: Branch<T> | undefined, depth: number, waiting: string, draw: (value: T) => HTMLElement[]) {
    if (branch?.error) return [noteRow(depth, branch.error, true)];
    return branch?.value === undefined ? [noteRow(depth, waiting)] : draw(branch.value);
  }

  function tableRows(source: DbSource, schema: string, table: DbTable): HTMLElement[] {
    const { connection, driver } = source;
    const key = keyOf(connection.id, schema, table.name);
    // Its keys are in the tab: there can be millions.
    const isRedis = driver.family === "redis";
    const isOpen = !isRedis && expanded.has(key);
    const openTable = (view: "rows" | "ddl"): void => tabs.openTable(source, schema, table.name, view);
    const main = row({
      id: key,
      testid: "db-table",
      depth: 3,
      open: isRedis ? undefined : isOpen,
      icon: table.view ? "view" : "table",
      name: tableLabel(table.name),
      title: `${tableLabel(table.name)}\nDouble-click to see ${isRedis ? "them" : "the rows"}`,
      click: (event) => {
        const arrow = !isRedis && (event.target as Element).closest(".file-arrow");
        if (arrow) toggle(key, details, () => openDetails(connection, schema, table.name));
        else render();
        // No count means the keyboard.
        if (!arrow && (event.detail === 0 || event.detail === 2)) openTable("rows");
      },
      menu: (anchor, point) =>
        openMenu(
          host,
          anchor,
          [
            { label: "Show rows", testid: "db-rows", run: () => openTable("rows") },
            ...(isRedis
              ? []
              : [
                  {
                    label: "View details",
                    testid: "db-details",
                    run: () => openDetailsDialog(host, api, source, schema, table.name, table.view),
                  },
                ]),
            ...(driver.has_ddl ? [{ label: "Show DDL", testid: "db-ddl", run: () => openTable("ddl") }] : []),
            ...(isRedis
              ? []
              : [
                  {
                    label: "Copy name",
                    testid: "db-copy-name",
                    run: () => void navigator.clipboard.writeText(table.name),
                  },
                ]),
          ],
          point,
        ),
    });
    if (!isOpen) return [main];
    return [
      main,
      ...below(details.get(key), 4, "Reading columns…", ({ columns, indexes }) => [
        ...columns.map((column) =>
          row({
            id: `${key}.${column.name}`,
            testid: "db-column",
            depth: 4,
            icon: column.key ? "key" : "column",
            name: column.name,
            more: `${column.type}${column.nullable ? "" : " · not null"}`,
            title: column.remarks ?? undefined,
            click: () => render(),
          }),
        ),
        ...indexes.map((index) =>
          row({
            id: `${key}#${index.name}`,
            testid: "db-index",
            depth: 4,
            icon: "index",
            name: index.name,
            more: `(${index.columns.join(", ")})${index.unique ? " unique" : ""}`,
            click: () => render(),
          }),
        ),
      ]),
    ];
  }

  function schemaRows(source: DbSource, name: string): HTMLElement[] {
    const { connection, driver } = source;
    const key = keyOf(connection.id, name);
    const isOpen = expanded.has(key);
    const wanted = plain(search.value);
    const main = row({
      id: key,
      testid: "db-schema",
      depth: 2,
      open: isOpen,
      icon: "schema",
      name: schemaLabel(driver.family, name),
      click: () => toggle(key, tables, () => openSchema(connection, name)),
    });
    if (!isOpen) return [main];
    return [
      main,
      ...below(tables.get(key), 3, "Reading tables…", (found) => {
        const shown = found.filter((table) => plain(tableLabel(table.name)).includes(wanted));
        if (!shown.length) return [noteRow(3, found.length ? "No table matches." : "No tables.")];
        return shown.flatMap((table) => tableRows(source, name, table));
      }),
    ];
  }

  function connectionItem(group: DbGroup, connection: DbConnection): HTMLElement {
    const source = sourceOf(group, connection);
    const key = keyOf(connection.id);
    const isOpen = expanded.has(key);
    const branch = schemas.get(key);
    const state = branch?.value ? "connected" : branch?.error ? "failed" : "";
    const menu = (anchor: HTMLElement, point?: { x: number; y: number }): void => {
      if (source) connectionMenu(source, anchor, point);
    };
    return h(
      "div",
      { class: "db-connection", data: { id: connection.id } },
      h(
        "div",
        { class: "db-row", on: { pointerdown: drag(group.connections, (order) => api.reorderDbConnections(order)) } },
        row({
          id: key,
          testid: "db-connection",
          depth: 1,
          open: isOpen,
          icon: `connection ${state}`,
          name: connection.environment,
          more: `${connection.host}:${connection.port}`,
          title: `${connection.username ? `${connection.username}@` : ""}${connection.host}:${connection.port}${connection.database ? `/${connection.database}` : ""}`,
          click: () => toggle(key, schemas, () => openConnection(connection)),
          menu,
        }),
        h(
          "div",
          { class: "space-actions" },
          h("button", {
            type: "button",
            class: "icon-button",
            testid: "db-open-console",
            data: { id: connection.id },
            title: "Open console",
            "aria-label": `Open a console on ${connection.environment} of ${group.name}`,
            text: "❯_",
            on: { click: () => source && tabs.openConsole(source) },
          }),
          h("button", {
            type: "button",
            class: "icon-button",
            testid: "db-connection-menu",
            data: { id: connection.id },
            "aria-label": `Options for ${connection.environment} of ${group.name}`,
            text: "⋯",
            on: { click: (event) => menu(event.currentTarget as HTMLElement) },
          }),
        ),
      ),
      ...(isOpen && source
        ? below(branch, 2, "Connecting…", ({ names }) => names.flatMap((name) => schemaRows(source, name)))
        : []),
    );
  }

  function groupItem(group: DbGroup): HTMLElement {
    const isOpen = !folded.has(group.id);
    const engine = drivers.find((item) => item.engine === group.engine)?.name ?? group.engine;
    return h(
      "div",
      { class: "db-group", testid: "db-group", data: { id: group.id } },
      h(
        "div",
        { class: "db-row", on: { pointerdown: drag(groups ?? [], (order) => api.reorderDbGroups(order)) } },
        row({
          id: `group:${group.id}`,
          testid: "db-group-row",
          depth: 0,
          open: isOpen,
          icon: "database",
          name: group.name,
          more: engine,
          title: [group.name, engine, group.shared ? "Shown in all projects" : null, group.description]
            .filter(Boolean)
            .join("\n"),
          click: () => foldGroup(group),
          menu: (anchor, point) => groupMenu(group, anchor, point),
        }),
        h(
          "div",
          { class: "space-actions" },
          h("button", {
            type: "button",
            class: "icon-button",
            testid: "db-group-add",
            data: { id: group.id },
            title: "New connection",
            "aria-label": `New connection in ${group.name}`,
            text: "＋",
            on: { click: () => editConnection(group, null) },
          }),
          h("button", {
            type: "button",
            class: "icon-button",
            testid: "db-group-menu",
            data: { id: group.id },
            "aria-label": `Options for ${group.name}`,
            text: "⋯",
            on: { click: (event) => groupMenu(group, event.currentTarget as HTMLElement) },
          }),
        ),
      ),
      isOpen && group.description ? h("p", { class: "db-description", text: group.description }) : null,
      isOpen
        ? h(
            "div",
            { class: "db-connections" },
            ...(group.connections.length
              ? group.connections.map((connection) => connectionItem(group, connection))
              : [noteRow(1, "No connections yet. Add one for each environment with ＋.")]),
          )
        : null,
    );
  }

  function render(): void {
    if (dragging) return;
    const focused = focusKey(document.activeElement);
    const text = !target
      ? "Choose a project to see its databases."
      : (error ?? (!groups ? "Reading databases…" : groups.length ? "" : "No databases yet. Add a DB group with ＋."));
    note.textContent = text;
    note.hidden = !text;
    list.replaceChildren(...(target ? (groups ?? []) : []).map(groupItem));
    if (document.activeElement === document.body) findByFocusKey(list, focused)?.focus();
  }

  async function load(): Promise<void> {
    const project = target;
    if (!open || !project) return;
    const mine = (turn += 1);
    try {
      const [nextDrivers, next] = await Promise.all([api.listDrivers(), api.listDatabases(project)]);
      if (mine !== turn || dragging) return;
      const same = JSON.stringify([next, nextDrivers]) === JSON.stringify([groups, drivers]);
      [groups, drivers] = [next, nextDrivers];
      // Drawing again for nothing could swallow a click that is under way.
      if (same && error === null) return;
      error = null;
    } catch (thrown) {
      if (mine !== turn) return;
      error = errorMessage(thrown);
    }
    render();
  }

  render();
  return {
    element,
    show(next) {
      if (JSON.stringify(next) === JSON.stringify(target)) return;
      target = next;
      turn += 1;
      groups = null;
      error = null;
      render();
      void load();
    },
    setOpen(next) {
      open = next;
      element.hidden = !next;
      void load();
    },
    refresh: load,
  };
}
