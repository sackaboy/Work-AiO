import { h } from "../dom";

const KEY_STEP = 24;

export interface ResizeOptions {
  label: string;
  testid: string;
  /** The panel whose width changes. */
  panel: HTMLElement;
  /** The edge of the panel that is dragged. */
  edge: "left" | "right";
  /** CSS variable that holds the width; also the name under which it is remembered. */
  variable: string;
  min: number;
  max: number;
}

/** A handle on the edge of a panel: drag it, use the arrow keys, or double-click for the default width. */
export function createResizer(options: ResizeOptions): HTMLElement {
  const { panel, edge, variable, min, max } = options;
  const style = document.documentElement.style;
  const storageKey = `carson-cli.${variable}`;
  const direction = edge === "right" ? 1 : -1;

  function setWidth(width: number): void {
    const next = Math.round(Math.min(max, Math.max(min, width)));
    style.setProperty(variable, `${next}px`);
    localStorage.setItem(storageKey, String(next));
  }

  const handle = h("div", {
    class: `resizer ${edge}`,
    role: "separator",
    tabindex: "0",
    "aria-orientation": "vertical",
    "aria-label": options.label,
    testid: options.testid,
  });
  let drag: { x: number; width: number } | null = null;
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    handle.setPointerCapture?.(event.pointerId);
    handle.classList.add("dragging");
    drag = { x: event.clientX, width: panel.getBoundingClientRect().width };
  });
  handle.addEventListener("pointermove", (event) => {
    if (drag) setWidth(drag.width + (event.clientX - drag.x) * direction);
  });
  const end = (): void => {
    drag = null;
    handle.classList.remove("dragging");
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  handle.addEventListener("dblclick", () => {
    style.removeProperty(variable);
    localStorage.removeItem(storageKey);
  });
  handle.addEventListener("keydown", (event) => {
    const step = event.key === "ArrowRight" ? KEY_STEP : event.key === "ArrowLeft" ? -KEY_STEP : 0;
    if (!step) return;
    event.preventDefault();
    setWidth(panel.getBoundingClientRect().width + step * direction);
  });

  const stored = Number(localStorage.getItem(storageKey));
  if (stored > 0) setWidth(stored);
  return handle;
}
