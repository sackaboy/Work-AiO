import type { Terminal } from "@xterm/xterm";

import { h } from "../dom";
import type { CliApi, FoundFile, Target } from "./api";
import { isImage, placeIn, rowOf, wordsAt } from "./links";

/** An agent draws many times a second; its screen is read this often at most. */
const LOOK_MS = 400;
/** More would cover too much of the text. */
const MAX_IMAGES = 5;
/** Pictures that are kept for when their path comes into sight again. */
const MAX_KEPT = 20;

export interface TerminalImages {
  /** Shows the images whose paths are on screen, in a moment. */
  look(): void;
  /** Shows one image as large as the window. */
  enlarge(file: FoundFile): Promise<void>;
  dispose(): void;
}

/** A file that is written anew is another image. */
const keyOf = (file: FoundFile): string => `${file.modified} ${file.path}`;
const nameOf = (file: FoundFile): string => file.path.slice(file.path.lastIndexOf("/") + 1);
/** The terminal keeps the keyboard. */
const keepFocus = (event: MouseEvent): void => event.preventDefault();

/** Images that the text of a terminal names: small ones at its side, and a large one over everything. */
export function createTerminalImages(api: CliApi, target: Target, term: Terminal, element: HTMLElement): TerminalImages {
  const strip = h("div", { class: "terminal-images", testid: "terminal-images", hidden: true, on: { mousedown: keepFocus } });
  element.append(strip);
  /** Null for an image that cannot be shown, or that the user closed. */
  const known = new Map<string, HTMLElement | null>();
  let large: HTMLElement | null = null;
  let seen = "";
  let timer = 0;
  let again = false;
  let disposed = false;

  function shrink(): void {
    large?.remove();
    large = null;
  }

  const source = async (file: FoundFile): Promise<string> => {
    const bytes = await api.readImage(file.path);
    const kind = file.path.slice(file.path.lastIndexOf(".") + 1).toLowerCase();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new Blob([bytes], { type: `image/${kind === "jpg" ? "jpeg" : kind}` }));
    });
  };

  function showLarge(file: FoundFile, src: string): void {
    shrink();
    // Escape is heard only while the keyboard is in the terminal.
    term.focus();
    large = h(
      "button",
      {
        type: "button",
        class: "terminal-image-large",
        testid: "terminal-image-large",
        "aria-label": `Shrink ${nameOf(file)}`,
        on: { click: shrink, mousedown: keepFocus },
      },
      h("img", { src, alt: nameOf(file) }),
      h("span", { text: file.path }),
    );
    element.append(large);
  }

  function draw(files: FoundFile[]): void {
    const shown = files.flatMap((file) => known.get(keyOf(file)) ?? []);
    if (shown.length !== strip.children.length || shown.some((item, index) => item !== strip.children[index])) {
      strip.replaceChildren(...shown);
    }
    strip.hidden = shown.length === 0;
  }

  async function load(file: FoundFile): Promise<void> {
    try {
      const src = await source(file);
      const hide = (): void => {
        known.set(keyOf(file), null);
        item.remove();
        strip.hidden = strip.children.length === 0;
      };
      const item = h(
        "div",
        { class: "terminal-image", testid: "terminal-image", title: file.path },
        h(
          "button",
          { type: "button", "aria-label": `Enlarge ${nameOf(file)}`, on: { click: () => showLarge(file, src) } },
          h("img", { src, alt: nameOf(file) }),
        ),
        h("button", { type: "button", class: "terminal-image-hide", "aria-label": `Hide ${nameOf(file)}`, text: "×", on: { click: hide } }),
      );
      known.set(keyOf(file), item);
    } catch {
      known.set(keyOf(file), null);
    }
  }

  async function scan(): Promise<void> {
    // A hidden terminal looks again once it is shown.
    if (!element.clientWidth) return;
    const buffer = term.buffer.active;
    const rows = Array.from({ length: term.rows }, (_, index) => buffer.viewportY + index);
    const screen = rows.map((y) => buffer.getLine(y)?.translateToString(true) ?? "").join("\n");
    // The cursor blinks, which is no news.
    if (screen === seen) return;
    const words = rows
      .flatMap((y) => wordsAt((row) => rowOf(buffer.getLine(row)), y))
      .map(({ texts }) => texts.flatMap((text) => placeIn(text)?.path ?? []).filter(isImage))
      .filter((paths) => paths.length);
    const found = words.length ? await api.findFiles(target, words.flat()) : [];
    const files = new Map<string, FoundFile>();
    let from = 0;
    for (const paths of words) {
      const file = found.slice(from, (from += paths.length)).find((item) => item !== null);
      if (file) files.set(file.path, file);
    }
    const last = Array.from(files.values()).slice(-MAX_IMAGES);
    await Promise.all(last.filter((file) => !known.has(keyOf(file))).map(load));
    if (disposed) return;
    draw(last);
    const shown = new Set(last.map(keyOf));
    // The oldest first. What the user closed stays closed.
    for (const [key, item] of known) {
      if (known.size <= MAX_KEPT) break;
      if (item && !shown.has(key)) known.delete(key);
    }
    seen = screen;
  }

  function look(): void {
    if (disposed) return;
    if (timer) {
      again = true;
      return;
    }
    timer = window.setTimeout(async () => {
      again = false;
      // The next change of the screen tries again.
      await scan().catch(() => {});
      timer = 0;
      if (again) look();
    }, LOOK_MS);
  }

  // Before the terminal gets it: Escape would stop the agent.
  element.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !large) return;
      event.preventDefault();
      event.stopPropagation();
      shrink();
    },
    true,
  );

  return {
    look,
    async enlarge(file) {
      const src = await source(file);
      if (!disposed) showLarge(file, src);
    },
    dispose() {
      disposed = true;
      window.clearTimeout(timer);
    },
  };
}
