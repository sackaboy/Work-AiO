type Child = Node | string | null | undefined | false;
type Props = {
  class?: string;
  text?: string;
  testid?: string;
  data?: Record<string, string | number | null | undefined>;
  on?: Partial<{ [K in keyof HTMLElementEventMap]: (event: HTMLElementEventMap[K]) => void }>;
  [attribute: string]: unknown;
};

/**
 * Builds an element without ever parsing markup: strings become text nodes, so
 * content from Jira or the wiki can never inject HTML or script.
 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === "class") element.className = String(value);
    else if (name === "text") element.textContent = String(value);
    else if (name === "testid") element.setAttribute("data-testid", String(value));
    else if (name === "data") {
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (item !== undefined && item !== null) element.dataset[key] = String(item);
      }
    } else if (name === "on") {
      for (const [type, handler] of Object.entries(value as Record<string, EventListener>)) {
        element.addEventListener(type, handler);
      }
    } else if (value === true) element.setAttribute(name, "");
    else element.setAttribute(name, String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    element.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return element;
}

/** Stable identity of a control across re-renders, used to restore focus. */
export function focusKey(element: Element | null): string | null {
  if (!(element instanceof HTMLElement) || !element.dataset.testid) return null;
  return `${element.dataset.testid}:${element.dataset.id ?? ""}`;
}

export function findByFocusKey(root: ParentNode, key: string | null): HTMLElement | null {
  if (!key) return null;
  const candidates = root.querySelectorAll<HTMLElement>("[data-testid]");
  return Array.from(candidates).find((element) => focusKey(element) === key) ?? null;
}

export function clear(element: Element): void {
  while (element.firstChild) element.removeChild(element.firstChild);
}
