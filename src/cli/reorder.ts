/** How long the items take to slide into place; the same as in cli.css. */
const SLIDE_MS = 160;
/** A press that moves less than this is a click. */
const THRESHOLD = 5;

export interface ReorderOptions {
  /** The direction in which the items are lined up. */
  axis: "x" | "y";
  /** From here to `end` the items must not be drawn again. */
  start(): void;
  /** Gets the `data-id` of the items in their new order, or null when it is still the old one. */
  end(order: string[] | null): void;
}

let active = false;

/** The click that follows a drag chooses nothing. One made with the keyboard has no `detail`. */
function swallow(event: MouseEvent): void {
  if (!event.detail) return;
  event.preventDefault();
  event.stopPropagation();
}

/**
 * Lets the user drag `item` among its siblings, which slide aside. Call it when the mouse button goes down.
 * Not the drag and drop of the browser: Tauri keeps that for files.
 */
export function reorder(press: PointerEvent, item: HTMLElement, { axis, start, end }: ReorderOptions): void {
  // The buttons in an item, such as the one that closes a tab, are only clicked. Ctrl opens the menu.
  if (active || press.button !== 0 || press.ctrlKey || (press.target as Element).closest(".icon-button")) return;
  const items = Array.from(item.parentElement!.children) as HTMLElement[];
  if (items.length < 2) return;
  const position = (event: MouseEvent): number => (axis === "x" ? event.clientX : event.clientY);
  const slide = (element: HTMLElement, distance: number): void => {
    element.style.transform = distance ? `translate${axis.toUpperCase()}(${distance}px)` : "";
  };
  const from = items.indexOf(item);
  let to = from;
  /** Where the items were when the drag began. */
  let places: Array<{ start: number; end: number }> = [];
  const listening = new AbortController();
  const { signal } = listening;

  function begin(): void {
    active = true;
    places = items.map((element) => {
      const box = element.getBoundingClientRect();
      return axis === "x" ? { start: box.left, end: box.right } : { start: box.top, end: box.bottom };
    });
    item.setPointerCapture?.(press.pointerId);
    item.parentElement!.classList.add("reordering");
    item.classList.add("dragged");
    window.addEventListener("click", swallow, true);
    window.addEventListener("pointerdown", () => window.removeEventListener("click", swallow, true), {
      capture: true,
      once: true,
    });
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      },
      { capture: true, signal },
    );
    start();
  }

  function move(event: PointerEvent): void {
    // The button was let go where this window could not see it.
    if (!event.buttons) return drop();
    const distance = position(event) - position(press);
    if (!places.length) {
      if (Math.abs(distance) < THRESHOLD) return;
      begin();
    }
    const own = places[from];
    // It stays within the list.
    const shift = Math.max(places[0].start - own.start, Math.min(distance, places[places.length - 1].end - own.end));
    const room = own.end - own.start + places[1].start - places[0].end;
    to = from;
    places.forEach((place, index) => {
      if (index === from) return slide(item, shift);
      const middle = (place.start + place.end) / 2;
      const step = index > from && own.end + shift > middle ? 1 : index < from && own.start + shift < middle ? -1 : 0;
      to += step;
      slide(items[index], -step * room);
    });
  }

  function cancel(): void {
    to = from;
    for (const other of items) if (other !== item) slide(other, 0);
    drop();
  }

  /** Slides the item to its new place, and only then tells. */
  function drop(): void {
    listening.abort();
    if (!places.length) return;
    item.classList.add("dropped");
    slide(item, to > from ? places[to].end - places[from].end : places[to].start - places[from].start);
    window.setTimeout(() => {
      item.parentElement?.classList.remove("reordering");
      item.classList.remove("dragged", "dropped");
      for (const element of items) slide(element, 0);
      active = false;
      const order = items.map((element) => element.dataset.id!);
      order.splice(to, 0, ...order.splice(from, 1));
      end(to === from ? null : order);
    }, SLIDE_MS);
  }

  window.addEventListener("pointermove", move, { signal });
  window.addEventListener("pointerup", drop, { signal });
  window.addEventListener("pointercancel", cancel, { signal });
}
