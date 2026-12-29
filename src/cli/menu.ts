import { h } from "../dom";

export interface MenuItem {
  label: string;
  icon?: HTMLElement;
  testid: string;
  disabled?: boolean;
  /** Has a line above it. */
  separated?: boolean;
  run(): void;
}

/** Opens more items next to it. */
export interface Submenu extends Omit<MenuItem, "run"> {
  items: MenuItem[];
}

/** Drops a menu below `anchor`, or at a point such as the mouse. A click elsewhere or Escape closes it. */
export function openMenu(
  host: HTMLElement,
  anchor: HTMLElement,
  items: Array<MenuItem | Submenu>,
  point?: { x: number; y: number },
): void {
  /** Gets the focus back, as `anchor` may be something that cannot have it, such as a tab. */
  const before = document.activeElement as HTMLElement | null;
  const button = (item: Omit<MenuItem, "run">, click: () => void): HTMLButtonElement =>
    h(
      "button",
      {
        type: "button",
        class: `menu-item${item.separated ? " separated" : ""}`,
        role: "menuitem",
        testid: item.testid,
        disabled: item.disabled,
        on: { click },
      },
      item.icon,
      item.label,
    );
  const row = (item: MenuItem | Submenu): HTMLElement => {
    if ("items" in item) return submenu(item);
    return button(item, () => {
      close();
      item.run();
    });
  };
  const menu = h("div", { class: "menu", role: "menu", testid: "menu" }, ...items.map(row));

  function submenu(item: Submenu): HTMLElement {
    const list = h("div", { class: "menu", role: "menu", "aria-label": item.label, hidden: true }, ...item.items.map(row));
    const show = (open: boolean): void => {
      if (item.disabled) return;
      list.hidden = !open;
      parent.setAttribute("aria-expanded", String(open));
      if (!open) return;
      const edge = parent.getBoundingClientRect();
      const size = list.getBoundingClientRect();
      const isRoom = edge.right + size.width + 8 <= window.innerWidth;
      list.style.left = fit(isRoom ? edge.right : edge.left - size.width, size.width, window.innerWidth);
      list.style.top = fit(edge.top - 5, size.height, window.innerHeight);
    };
    const enter = (): void => {
      show(true);
      list.querySelector("button")?.focus();
    };
    const parent = button(item, enter);
    parent.classList.add("has-more");
    parent.setAttribute("aria-haspopup", "menu");
    parent.setAttribute("aria-expanded", "false");
    return h(
      "div",
      {
        on: {
          mouseenter: () => show(true),
          mouseleave: () => show(false),
          keydown({ key }) {
            if (key === "ArrowRight" && list.hidden) enter();
            if (key !== "ArrowLeft" || list.hidden) return;
            show(false);
            parent.focus();
          },
        },
      },
      parent,
      list,
    );
  }

  function close(): void {
    document.removeEventListener("mousedown", onMouseDown, true);
    document.removeEventListener("keydown", onKey, true);
    menu.remove();
    // The browser would scroll code to its first line.
    before?.focus({ preventScroll: true });
  }
  function onMouseDown(event: MouseEvent): void {
    if (!menu.contains(event.target as Node)) close();
  }
  function onKey(event: KeyboardEvent): void {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      const inside = document.activeElement?.closest(".menu") ?? menu;
      const buttons = Array.from(inside.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")).filter(
        (item) => item.closest(".menu") === inside,
      );
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(current + step + buttons.length) % buttons.length].focus();
    } else if (event.key === "Escape") {
      close();
      anchor.focus({ preventScroll: true });
    } else return;
    event.preventDefault();
  }

  // Near the edge of the window it moves back inside.
  function fit(start: number, length: number, room: number): string {
    return `${Math.max(8, Math.min(start, room - length - 8))}px`;
  }
  const { left, bottom } = anchor.getBoundingClientRect();
  document.addEventListener("mousedown", onMouseDown, true);
  document.addEventListener("keydown", onKey, true);
  host.append(menu);
  const size = menu.getBoundingClientRect();
  menu.style.left = fit(point?.x ?? left, size.width, window.innerWidth);
  menu.style.top = fit(point?.y ?? bottom + 4, size.height, window.innerHeight);
  menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
}
