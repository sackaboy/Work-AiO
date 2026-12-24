import { errorMessage } from "./api";
import { findByFocusKey, focusKey, h } from "./dom";

export interface DialogOptions {
  title: string;
  body: HTMLElement;
  submitLabel: string;
  submitTestId?: string;
  /** For a dialog that has nothing to take back. */
  noCancel?: boolean;
  /** Resolve with an error message to keep the dialog open, or null when done. */
  onSubmit: () => Promise<string | null>;
}

/**
 * Modal dialog: Escape cancels, focus moves in and returns to the control that
 * opened it, and a failed submit keeps the user's input and shows the reason.
 * Returns the submit button.
 */
export function openDialog(host: HTMLElement, options: DialogOptions): HTMLButtonElement {
  const opener = document.activeElement as HTMLElement | null;
  const returnKey = focusKey(opener);
  const error = h("p", { class: "dialog-error", role: "alert", testid: "dialog-error", hidden: true });
  const submit = h("button", {
    type: "submit",
    class: "button primary",
    testid: options.submitTestId ?? "dialog-save",
    text: options.submitLabel,
  });
  const cancel = h("button", {
    type: "button",
    class: "button",
    testid: "dialog-cancel",
    text: "Cancel",
    on: { click: () => close() },
  });
  const form = h(
    "form",
    {
      class: "dialog",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": options.title,
      testid: "dialog",
      novalidate: true,
    },
    h("h2", { text: options.title }),
    options.body,
    error,
    h("div", { class: "dialog-actions" }, options.noCancel ? null : cancel, submit),
  );
  const overlay = h("div", { class: "overlay" }, form);

  let busy = false;
  function close(): void {
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    // A terminal or an editor has no key, but it is still the same element.
    (findByFocusKey(host.parentElement ?? document, returnKey) ?? opener)?.focus({ preventScroll: true });
  }
  function onKey(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    submit.disabled = true;
    let failure: string | null;
    try {
      failure = await options.onSubmit();
    } catch (thrown) {
      failure = errorMessage(thrown);
    }
    busy = false;
    submit.disabled = false;
    if (failure) {
      error.textContent = failure;
      error.hidden = false;
    } else {
      close();
    }
  });

  document.addEventListener("keydown", onKey, true);
  host.append(overlay);
  form.querySelector<HTMLElement>("input, select, textarea")?.focus();
  if (!form.contains(document.activeElement)) submit.focus();
  return submit;
}

/** A labelled control row used by dialog forms. */
export function field(label: string, control: HTMLElement): HTMLElement {
  return h("label", { class: "field" }, h("span", { class: "field-label", text: label }), control);
}
