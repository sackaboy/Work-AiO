import { errorMessage } from "../../api";
import { h } from "../../dom";
import type { TerminalPane } from "../terminal";
import type { CurlApi, CurlSample } from "./api";

const TITLE = "Sample variables";

/** A tab for the values that fill in the requests made from code. They are the same in all projects. */
export function createSamplesPane(api: CurlApi, onTitle: (title: string) => void): TerminalPane {
  let samples: CurlSample[] = [];
  /** As they are stored. Null until they are read: saving before that would lose them. */
  let kept: string | null = null;

  const save = h("button", {
    type: "button",
    class: "button small primary",
    testid: "curl-samples-save",
    title: "Save (⌘S)",
    text: "Save",
    disabled: true,
    on: { click: () => void store() },
  });
  const add = h("button", {
    type: "button",
    class: "button small",
    testid: "curl-sample-add",
    text: "＋ Variable",
    disabled: true,
    on: {
      click: () => {
        const sample = { name: "", value: "" };
        samples.push(sample);
        const row = sampleRow(sample);
        rows.append(row);
        row.querySelector("input")!.focus();
      },
    },
  });
  const status = h("span", { class: "curl-status", role: "status", testid: "curl-samples-status" });
  const rows = h("div");
  const element = h(
    "div",
    { class: "db-pane curl-pane", testid: "curl-samples" },
    h("div", { class: "db-toolbar" }, save, status),
    h(
      "div",
      { class: "curl-fields" },
      h("p", {
        class: "db-hint",
        text: "▶ fills these in wherever a variable of the address, a parameter, a header or a field of the body has the same name. userId, user_id and User-Id are the same. Requests that are saved do not change.",
      }),
      rows,
      add,
    ),
  );

  /** Without the rows where nothing is typed. */
  const filled = (): CurlSample[] => samples.filter(({ name, value }) => name.trim() || value);
  const isEdited = (): boolean => kept !== null && JSON.stringify(filled()) !== kept;

  function update(): void {
    onTitle(isEdited() ? `${TITLE} ●` : TITLE);
  }

  function tell(text: string, failed = false): void {
    status.textContent = text;
    status.classList.toggle("error", failed);
  }

  function sampleRow(sample: CurlSample): HTMLElement {
    const input = (key: keyof CurlSample, label: string): HTMLInputElement => {
      const box = h("input", {
        type: "text",
        testid: `curl-sample-${key}`,
        value: sample[key],
        "aria-label": label,
        placeholder: label,
        autocomplete: "off",
        spellcheck: "false",
        on: {
          input: () => {
            sample[key] = box.value;
            tell("");
            update();
          },
        },
      });
      return box;
    };
    const row = h(
      "div",
      { class: "curl-field" },
      h("span", { "aria-hidden": "true", text: "=" }),
      input("name", "Name"),
      input("value", "Value"),
      h("button", {
        type: "button",
        class: "icon-button",
        testid: "curl-sample-remove",
        "aria-label": "Remove variable",
        text: "×",
        on: {
          click: () => {
            samples.splice(samples.indexOf(sample), 1);
            row.remove();
            tell("");
            update();
          },
        },
      }),
    );
    return row;
  }

  async function store(): Promise<void> {
    if (kept === null) return;
    const copy = structuredClone(filled());
    try {
      await api.saveCurlSamples(copy);
      kept = JSON.stringify(copy);
      tell("Saved");
    } catch (thrown) {
      tell(errorMessage(thrown), true);
    }
    update();
  }

  element.addEventListener("keydown", (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key !== "s") return;
    event.preventDefault();
    event.stopPropagation();
    void store();
  });

  return {
    element,
    async start() {
      update();
      try {
        samples = await api.listCurlSamples();
      } catch (thrown) {
        return tell(errorMessage(thrown), true);
      }
      kept = JSON.stringify(samples);
      rows.replaceChildren(...samples.map(sampleRow));
      save.disabled = add.disabled = false;
    },
    focus() {
      if (!element.contains(document.activeElement)) add.focus();
    },
    isBusy: async () => isEdited(),
    state: () => "idle",
    dispose: () => element.remove(),
  };
}
