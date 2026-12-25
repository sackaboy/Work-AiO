import { h } from "./dom";

/** Tags kept as-is. Anything else is unwrapped (its text and children stay). */
const KEPT = new Set([
  "p", "div", "br", "hr", "strong", "b", "em", "i", "u", "s", "strike", "del", "ins",
  "code", "pre", "blockquote", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6",
  "table", "thead", "tbody", "tr", "th", "td", "sub", "sup",
]);
/** Tags removed together with everything inside them. */
const DROPPED = new Set([
  "script", "style", "iframe", "object", "embed", "link", "meta", "template", "noscript",
  "svg", "math", "form", "input", "button", "textarea", "select", "title", "head",
]);

/** An element that is closed, or a line break. `List<String>` in plain text is neither. */
const LOOKS_LIKE_HTML = new RegExp(`<(${[...KEPT, ...DROPPED, "a", "span", "font"].join("|")})(\\s[^>]*)?>[\\s\\S]*</\\1\\s*>|<[bh]r\\s*/?>`, "i");
const ENTITY = /&(nbsp|amp|lt|gt|quot|#\d+);/gi;

const decoded = (entity: string): string => new DOMParser().parseFromString(entity, "text/html").body.textContent ?? entity;

function safeHref(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function convert(node: Node, openLink: (url: string) => void): Node | null {
  if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent ?? "");
  if (!(node instanceof Element)) return null;
  const tag = node.tagName.toLowerCase();
  if (DROPPED.has(tag)) return null;
  if (tag === "img") {
    const alt = node.getAttribute("alt");
    return alt ? document.createTextNode(`[${alt}]`) : null;
  }

  const children = Array.from(node.childNodes)
    .map((child) => convert(child, openLink))
    .filter((child): child is Node => child !== null);

  if (tag === "a") {
    const href = safeHref(node.getAttribute("href"));
    if (href) {
      const link = h("a", {
        href,
        title: href,
        rel: "noopener noreferrer",
        on: {
          click: (event) => {
            event.preventDefault();
            openLink(href);
          },
        },
      });
      link.append(...children);
      return link;
    }
  }

  if (KEPT.has(tag)) {
    // Attributes are never copied: no style, class, handler or src can come through.
    const element = document.createElement(tag);
    element.append(...children);
    return element;
  }
  const fragment = document.createDocumentFragment();
  fragment.append(...children);
  return fragment;
}

/**
 * Renders Jira text. Plain text stays plain; HTML is rebuilt from an allow-list of
 * tags (no attributes, no images, links only http/https) so it can show
 * formatting without ever injecting markup or script.
 */
export function renderRichText(source: string, openLink: (url: string) => void): HTMLElement {
  if (!LOOKS_LIKE_HTML.test(source)) return h("div", { class: "rich pre", text: source.replace(ENTITY, decoded) });
  const parsed = new DOMParser().parseFromString(source, "text/html");
  const root = h("div", { class: "rich" });
  for (const node of Array.from(parsed.body.childNodes)) {
    const converted = convert(node, openLink);
    if (converted) root.append(converted);
  }
  return root;
}
