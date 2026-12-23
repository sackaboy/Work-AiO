import { h } from "../dom";

export interface MenuItem {
  label: string;
  icon?: HTMLElement;
  testid: string;
  run(): void;
}

/** Drops a menu below `anchor`. A click elsewhere or Escape closes it. */
export function openMenu(host: HTMLElement, anchor: HTMLElement, items: MenuItem[]): void {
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
      anchor.focus();
    } else return;
    event.preventDefault();
  }

  const { left, bottom } = anchor.getBoundingClientRect();
  menu.style.left = `${left}px`;
  menu.style.top = `${bottom + 4}px`;
  document.addEventListener("mousedown", onMouseDown, true);
  document.addEventListener("keydown", onKey, true);
  host.append(menu);
  menu.querySelector("button")?.focus();
}
