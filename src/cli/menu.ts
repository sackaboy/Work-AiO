import { h } from "../dom";

export interface MenuItem {
  label: string;
  icon?: HTMLElement;
  testid: string;
  run(): void;
}

/** Drops a menu below `anchor`, or at a point such as the mouse. A click elsewhere or Escape closes it. */
export function openMenu(
  host: HTMLElement,
  anchor: HTMLElement,
  items: MenuItem[],
  point?: { x: number; y: number },
): void {
  /** Gets the focus back, as `anchor` may be something that cannot have it, such as a tab. */
  const before = document.activeElement as HTMLElement | null;
  const menu = h(
    "div",
    { class: "menu", role: "menu", testid: "menu" },
    ...items.map((item) =>
      h(
        "button",
        {
          type: "button",
          class: "menu-item",
          role: "menuitem",
          testid: item.testid,
          on: {
            click: () => {
              close();
              item.run();
            },
          },
        },
        item.icon,
        item.label,
      ),
    ),
  );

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
    const buttons = Array.from(menu.querySelectorAll("button"));
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(current + step + buttons.length) % buttons.length].focus();
    } else if (event.key === "Escape") {
      close();
      anchor.focus({ preventScroll: true });
    } else return;
    event.preventDefault();
  }

  const { left, bottom } = anchor.getBoundingClientRect();
  document.addEventListener("mousedown", onMouseDown, true);
  document.addEventListener("keydown", onKey, true);
  host.append(menu);
  // Near the edge of the window it moves back inside.
  const size = menu.getBoundingClientRect();
  const fit = (start: number, length: number, room: number): string => `${Math.max(8, Math.min(start, room - length - 8))}px`;
  menu.style.left = fit(point?.x ?? left, size.width, window.innerWidth);
  menu.style.top = fit(point?.y ?? bottom + 4, size.height, window.innerHeight);
  menu.querySelector("button")?.focus();
}
