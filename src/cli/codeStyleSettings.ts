import { errorMessage } from "../api";
import { field } from "../dialog";
import { findByFocusKey, focusKey, h } from "../dom";
import {
  chooseStyle,
  chosenStyle,
  dropStyle,
  followsFiles,
  GOOGLE,
  importStyle,
  type Indents,
  isKept,
  setFollowsFiles,
  setIndents,
  styleIndents,
  styleNames,
} from "./codeStyle";

const COLUMNS: Array<[Exclude<keyof Indents, "tabs">, string]> = [
  ["size", "Indent"],
  ["continuation", "Continuation"],
  ["tabWidth", "Tab size"],
];
const MAX_COLUMNS = 16;

/** The page of the settings for how code is laid out. `changed` is for the files that are open. */
export function createCodeStylePage(changed: () => void): HTMLElement {
  const problem = h("p", { class: "dialog-error", testid: "style-error", role: "alert", hidden: true });
  const choice = h("div", { class: "plugin-choices" });
  const table = h("table", { class: "style-table" });
  const file = h("input", {
    type: "file",
    accept: ".xml",
    hidden: true,
    testid: "style-file",
    "aria-label": "Code style to import",
    on: { change: () => void importFile() },
  });

  /** Does something with the styles, and shows them as they are then. */
  function attempt(work: () => void, show = draw): void {
    problem.hidden = true;
    try {
      work();
      changed();
    } catch (thrown) {
      problem.textContent = errorMessage(thrown);
      problem.hidden = false;
    }
    const focused = focusKey(document.activeElement);
    show();
    findByFocusKey(choice, focused)?.focus();
  }

  async function importFile(): Promise<void> {
    const chosen = file.files?.[0];
    if (!chosen) return;
    const text = await chosen.text();
    // So that the same file can be chosen again.
    file.value = "";
    attempt(() => importStyle(text));
  }

  function draw(): void {
    drawChoice();
    drawTable();
  }

  function drawChoice(): void {
    const name = chosenStyle();
    const select = h(
      "select",
      { testid: "style-choice", on: { change: () => attempt(() => chooseStyle(select.value)) } },
      ...styleNames().map((value) => h("option", { value, text: value === GOOGLE ? `${value} (default)` : value })),
    );
    select.value = name;
    const button = (testid: string, text: string, click: () => void): HTMLElement =>
      h("button", { type: "button", class: "button small", testid, text, on: { click } });
    choice.replaceChildren(
      field("Style", select),
      h(
        "div",
        { class: "plugin-actions" },
        button("style-import", "Import…", () => file.click()),
        isKept(name) ? button("style-drop", name === GOOGLE ? "Restore defaults" : "Remove", () => attempt(() => dropStyle(name))) : null,
      ),
      h(
        "label",
        { class: "check" },
        h("input", {
          type: "checkbox",
          testid: "style-follow",
          checked: followsFiles(),
          on: { change: (event) => attempt(() => setFollowsFiles((event.currentTarget as HTMLInputElement).checked)) },
        }),
        "While typing, follow the indentation that a file or its project already has",
      ),
    );
  }

  function drawTable(): void {
    table.replaceChildren(
      h("tr", {}, ...["Language", ...COLUMNS.map(([, label]) => label), "Use tabs"].map((text) => h("th", { scope: "col", text }))),
      ...styleIndents().map(({ language, indents }) => {
        const change = (part: Partial<Indents>): void => {
          Object.assign(indents, part);
          // Now there is something to restore. The table stays, and with it the focus.
          attempt(() => setIndents(language.id, indents), drawChoice);
        };
        return h(
          "tr",
          { testid: "style-language", data: { id: language.id } },
          h("th", { scope: "row", text: language.label }),
          ...COLUMNS.map(([key, label]) => {
            const input = h("input", {
              type: "number",
              min: "1",
              max: String(MAX_COLUMNS),
              value: String(indents[key]),
              "aria-label": `${label} of ${language.label}`,
              data: { key },
              on: {
                change: () => {
                  const value = Math.round(Number(input.value));
                  if (value >= 1 && value <= MAX_COLUMNS) change({ [key]: value });
                  input.value = String(indents[key]);
                },
              },
            });
            return h("td", {}, input);
          }),
          h(
            "td",
            {},
            h("input", {
              type: "checkbox",
              checked: indents.tabs,
              "aria-label": `Use tabs in ${language.label}`,
              on: { change: (event) => change({ tabs: (event.currentTarget as HTMLInputElement).checked }) },
            }),
          ),
        );
      }),
    );
  }

  draw();
  return h("div", { role: "tabpanel", testid: "code-style" }, choice, file, problem, table);
}
