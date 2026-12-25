import { errorMessage } from "../../api";
import { field, openDialog } from "../../dialog";
import { h } from "../../dom";
import type { Target } from "../api";
import type { ConnectionInput, DatabaseApi, DbConnection, DbGroup, Driver, Engine } from "./api";

/** Names to choose from; any other is fine too. */
const ENVIRONMENTS = ["local", "dev", "qa", "sandbox", "staging", "production"];

const sizeOf = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** Tells whether a driver is here, with a button to get it and, where that is `removable`, to remove it. */
function driverState(api: DatabaseApi, driver: Driver, removable: boolean): HTMLElement {
  const status = h("span", { class: "driver-status", role: "status", testid: "driver-status" });
  const button = h("button", {
    type: "button",
    class: "button small",
    testid: "driver-button",
    data: { id: driver.engine },
    on: { click: () => void toggle() },
  });

  function render(problem?: string): void {
    status.textContent = problem ?? (driver.installed ? "Downloaded" : "Not downloaded");
    status.classList.toggle("error", problem !== undefined);
    button.disabled = false;
    button.hidden = driver.installed && !removable;
    button.textContent = driver.installed ? "Remove" : `Download (${sizeOf(driver.size)})`;
    button.setAttribute("aria-label", `${driver.installed ? "Remove" : "Download"} the driver for ${driver.name}`);
  }

  async function toggle(): Promise<void> {
    button.disabled = true;
    status.classList.remove("error");
    if (!driver.installed) status.textContent = "Downloading…";
    try {
      await (driver.installed ? api.removeDriver(driver.engine) : api.installDriver(driver.engine));
      driver.installed = !driver.installed;
      render();
    } catch (thrown) {
      render(errorMessage(thrown));
    }
  }

  render();
  return h("div", { class: "driver-state" }, status, button);
}

/** Every driver, where it comes from and whether it is on this computer. */
export function openDriversDialog(host: HTMLElement, api: DatabaseApi, drivers: Driver[]): void {
  openDialog(host, {
    title: "Database drivers",
    body: h(
      "div",
      { class: "dialog-body drivers" },
      h("p", {
        class: "space-note",
        text: "Downloaded from Maven Central, where the makers publish them, and checked before they are used.",
      }),
      h(
        "ul",
        {},
        ...drivers.map((driver) =>
          h(
            "li",
            { class: "driver", testid: "driver", data: { id: driver.engine } },
            h(
              "div",
              { class: "driver-text" },
              h("strong", { text: driver.name }),
              h("span", { text: `${driver.version} · by ${driver.vendor}` }),
              h("span", { class: "driver-url", title: driver.url, text: driver.url.replace(/^https:\/\//, "") }),
            ),
            driverState(api, driver, true),
          ),
        ),
      ),
    ),
    submitLabel: "Done",
    noCancel: true,
    onSubmit: async () => null,
  });
}

export function openGroupDialog(
  host: HTMLElement,
  api: DatabaseApi,
  target: Target,
  drivers: Driver[],
  group: DbGroup | null,
  saved: (id: number) => Promise<void>,
): void {
  const name = h("input", {
    type: "text",
    testid: "db-name",
    value: group?.name ?? "",
    placeholder: "Orders",
    autocomplete: "off",
  });
  const engine = h(
    "select",
    { testid: "db-engine", on: { change: () => showDriver() } },
    ...drivers.map((driver) => h("option", { value: driver.engine, text: driver.name })),
  );
  engine.value = group?.engine ?? "mysql";
  const description = h("textarea", { testid: "db-description", rows: "3" });
  description.value = group?.description ?? "";
  const shared = h("input", { type: "checkbox", testid: "db-shared", checked: group?.shared ?? false });
  const driver = h("div");
  function showDriver(): void {
    const chosen = drivers.find((item) => item.engine === engine.value);
    driver.replaceChildren(chosen ? driverState(api, chosen, false) : "");
  }
  showDriver();

  openDialog(host, {
    title: group ? "Edit DB group" : "New DB group",
    body: h(
      "div",
      { class: "dialog-body db-form" },
      field("Name", name),
      field("Database", engine),
      h("div", { class: "field" }, h("span", { class: "field-label", text: "Driver" }), driver),
      field("Description", description),
      h("label", { class: "check" }, shared, "Show in all projects"),
    ),
    submitLabel: "Save",
    onSubmit: async () => {
      const id = await api.saveDbGroup(target, {
        id: group?.id ?? null,
        name: name.value,
        engine: engine.value as Engine,
        description: description.value,
        shared: shared.checked,
      });
      await saved(id);
      return null;
    },
  });
}

export function openConnectionDialog(
  host: HTMLElement,
  api: DatabaseApi,
  group: DbGroup,
  driver: Driver,
  connection: DbConnection | null,
  saved: (id: number) => Promise<void>,
): void {
  const input = (testid: string, value: string, more: Record<string, unknown> = {}): HTMLInputElement =>
    h("input", { type: "text", testid, value, autocomplete: "off", spellcheck: "false", ...more });
  const environment = input("db-environment", connection?.environment ?? "", {
    placeholder: "staging",
    list: "db-environments",
  });
  const server = input("db-host", connection?.host ?? "", { placeholder: "db.example.com" });
  const port = input("db-port", String(connection?.port ?? driver.port), { type: "number", min: "1", max: "65535" });
  const username = input("db-user", connection?.username ?? "");
  const password = input("db-password", "", {
    type: "password",
    autocomplete: "new-password",
    placeholder: connection?.has_password ? "Unchanged" : "",
  });
  const database = input("db-database", connection?.database ?? "");
  const parameters = input("db-parameters", connection?.parameters ?? "", {
    placeholder:
      { sqlserver: "trustServerCertificate=true", mongodb: "authSource=admin&replicaSet=rs0", redis: "ssl=true" }[
        group.engine as string
      ] ?? "name=value&name=value",
  });
  const readOnly = h("input", {
    type: "checkbox",
    testid: "db-read-only",
    checked: !driver.can_write || (connection?.read_only ?? true),
    disabled: !driver.can_write,
  });
  const status = h("p", { class: "db-test", role: "status", testid: "db-test-status" });
  const test = h("button", {
    type: "button",
    class: "button small",
    testid: "db-test",
    text: "Test connection",
    on: { click: () => void tryIt() },
  });

  const typed = (): ConnectionInput => ({
    id: connection?.id ?? null,
    group_id: group.id,
    environment: environment.value,
    host: server.value,
    port: Number(port.value),
    username: username.value,
    password: password.value || !connection?.has_password ? password.value : null,
    database: database.value,
    parameters: parameters.value,
    read_only: readOnly.checked,
  });
  const portProblem = (): string | null =>
    port.validity.valid && port.value ? null : "Enter a port between 1 and 65535";

  async function tryIt(): Promise<void> {
    const problem = portProblem();
    status.classList.toggle("error", problem !== null);
    status.textContent = problem ?? "Connecting…";
    if (problem) return;
    test.disabled = true;
    try {
      status.textContent = `✓ Connected to ${await api.testDbConnection(typed())}`;
    } catch (thrown) {
      status.classList.add("error");
      status.textContent = errorMessage(thrown);
    }
    test.disabled = false;
  }

  openDialog(host, {
    title: `${connection ? "Edit" : "New"} connection · ${group.name}`,
    body: h(
      "div",
      { class: "dialog-body db-form" },
      h("datalist", { id: "db-environments" }, ...ENVIRONMENTS.map((value) => h("option", { value }))),
      field("Environment", environment),
      h("div", { class: "db-server" }, field("Host", server), field("Port", port)),
      field("User", username),
      field("Password", password),
      field(
        group.engine === "oracle"
          ? "Service name"
          : group.engine === "redis"
            ? "Number of the database (optional)"
            : "Database (optional)",
        database,
      ),
      field("Driver parameters (optional)", parameters),
      h("label", { class: "check" }, readOnly, "Read-only"),
      driver.can_write
        ? null
        : h("p", { class: "db-hint", text: `Work-AiO can only read ${driver.name} so far.` }),
      h("div", { class: "db-test-row" }, test, status),
    ),
    submitLabel: "Save",
    onSubmit: async () => {
      const problem = portProblem();
      if (problem) return problem;
      await saved(await api.saveDbConnection(typed()));
      return null;
    },
  });
}
