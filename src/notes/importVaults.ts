import { errorMessage } from "../api";
import { openDialog } from "../dialog";
import { h } from "../dom";
import type { FoundVault, ImportedVault, NotesApi } from "./api";

/** Lets the user choose among the vaults of Obsidian and copies them. */
export function openImport(host: HTMLElement, api: NotesApi, onDone: (imported: ImportedVault[]) => void): void {
  const chosen = new Set<string>();
  const list = h("div", { class: "vault-list", testid: "obsidian-vaults" }, h("p", { class: "changes-note", text: "Looking for vaults…" }));
  const body = h(
    "div",
    { class: "dialog-body import-vaults" },
    h("p", {
      class: "changes-note",
      text: "The vaults are copied to “Carson Notes” in your home folder. The originals stay as they are, and later changes are not taken over. Settings of plugins, .git and deleted notes are left out.",
    }),
    list,
  );
  const submit = openDialog(host, {
    title: "Import from Obsidian",
    body,
    submitLabel: "Import",
    submitTestId: "import-vaults",
    async onSubmit() {
      submit.textContent = "Importing…";
      const imported = await api.importObsidianVaults([...chosen]).finally(update);
      onDone(imported);
      const failed = imported.filter((vault) => vault.error);
      // Those that worked must not be copied once more.
      for (const row of list.querySelectorAll<HTMLInputElement>("input")) {
        if (failed.some((vault) => vault.id === row.dataset.id)) continue;
        row.checked = false;
        chosen.delete(row.dataset.id!);
      }
      update();
      return failed.length ? failed.map(({ name, error }) => `${name}: ${error}`).join("\n") : null;
    },
  });

  function update(): void {
    submit.disabled = chosen.size === 0;
    submit.textContent = chosen.size > 1 ? `Import ${chosen.size} vaults` : "Import";
  }

  function row(vault: FoundVault): HTMLElement {
    const box = h("input", {
      type: "checkbox",
      testid: "obsidian-vault",
      data: { id: vault.id },
      disabled: vault.problem !== null,
      on: {
        change: () => {
          if (box.checked) chosen.add(vault.id);
          else chosen.delete(vault.id);
          update();
        },
      },
    });
    return h(
      "label",
      { class: "vault-row" },
      box,
      h(
        "span",
        { class: "vault-text" },
        h("strong", { text: vault.name }),
        h("span", { text: vault.problem ?? `${vault.notes} ${vault.notes === 1 ? "note" : "notes"} · ${vault.path}` }),
      ),
    );
  }

  update();
  api.findObsidianVaults().then(
    (vaults) =>
      list.replaceChildren(
        ...(vaults.length
          ? vaults.map(row)
          : [h("p", { class: "changes-note", text: "No vault of Obsidian was found on this Mac. “Open folder as vault…” takes any folder with notes." })]),
      ),
    (thrown) => list.replaceChildren(h("p", { class: "dialog-error", text: errorMessage(thrown) })),
  );
}
