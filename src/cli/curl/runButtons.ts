import { type Extension, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";

import { h } from "../../dom";
import type { RunPoint } from "./api";

/** The annotation that the user wants to run. */
export interface RunChoice {
  /** All of the code, as it is on screen. */
  text: string;
  line: number;
  urls: string[];
  anchor: HTMLElement;
}

const LOOK_MS = 400;
/** Most files have none of these, and need not be read any further. */
const ANNOTATION = /@(\w+\.)*(\w*(Mapping|Exchange)|GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\b/;

class RunButton extends WidgetType {
  constructor(
    readonly point: RunPoint,
    readonly run: (choice: RunChoice) => void,
  ) {
    super();
  }

  override eq(other: RunButton): boolean {
    return this.point.method === other.point.method && this.point.urls.join() === other.point.urls.join();
  }

  override toDOM(view: EditorView): HTMLElement {
    const { method, urls } = this.point;
    const label = `Run ${method} ${urls.join(", ")}`;
    const button = h("button", {
      type: "button",
      class: "run-button",
      testid: "run-endpoint",
      title: label,
      "aria-label": label,
      text: "▶",
      on: {
        // The cursor stays where it is.
        mousedown: (event) => event.preventDefault(),
        click: () => {
          // Edits may have moved the line since the button was made.
          const line = view.state.doc.lineAt(view.posAtDOM(button)).number;
          this.run({ text: view.state.sliceDoc(), line, urls, anchor: button });
        },
      },
    });
    return button;
  }
}

const setButtons = StateEffect.define<DecorationSet>();
const buttonField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(buttons, transaction) {
    for (const effect of transaction.effects) if (effect.is(setButtons)) return effect.value;
    return buttons.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** A button at the end of each line where an HTTP annotation starts. */
export function runButtons(
  find: (text: string) => Promise<RunPoint[]>,
  run: (choice: RunChoice) => void,
): Extension {
  return [
    buttonField,
    ViewPlugin.fromClass(
      class {
        timer = 0;
        gone = false;

        constructor(readonly view: EditorView) {
          void this.look();
        }

        update(change: ViewUpdate): void {
          if (!change.docChanged) return;
          window.clearTimeout(this.timer);
          this.timer = window.setTimeout(() => void this.look(), LOOK_MS);
        }

        async look(): Promise<void> {
          const { doc } = this.view.state;
          const text = this.view.state.sliceDoc();
          // Without the buttons the file can still be edited.
          const points = ANNOTATION.test(text) ? await find(text).catch(() => []) : [];
          if (this.gone || doc !== this.view.state.doc) return;
          if (!points.length && !this.view.state.field(buttonField).size) return;
          const buttons = points.map((point) =>
            Decoration.widget({ widget: new RunButton(point, run), side: 1 }).range(doc.line(point.line).to),
          );
          this.view.dispatch({ effects: setButtons.of(Decoration.set(buttons, true)) });
        }

        destroy(): void {
          this.gone = true;
          window.clearTimeout(this.timer);
        }
      },
    ),
  ];
}
