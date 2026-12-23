import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";

import { h } from "../dom";
import { createActivity } from "./activity";
import type { CliApi, Target, Tool } from "./api";
import { createInputQueue, cursorKeys, newLineKey, pastedImage, typedText } from "./input";
import { terminalTheme } from "./theme";

const FONT = '"JetBrains Mono"';
/** One text per bundled font file: Latin and Vietnamese letters are in separate files. */
const FONT_SAMPLES = ["Aa", "đườế"];

/**
 * xterm measures the font once. Measured too early, that is the fallback font,
 * and then every click lands on the wrong row.
 */
async function loadFonts(): Promise<void> {
  // Until the stylesheet is in, the page knows of no font to load.
  if (document.readyState !== "complete") {
    await new Promise((resolve) => window.addEventListener("load", resolve, { once: true }));
  }
  const fonts = ["400", "700"].flatMap((weight) =>
    FONT_SAMPLES.map((sample) => document.fonts.load(`${weight} 13px ${FONT}`, sample)),
  );
  await Promise.allSettled(fonts);
}

/** What the program in a terminal does; `ended` once it has exited. */
export type PaneState = "working" | "idle" | "ended";

export interface TerminalPane {
  element: HTMLElement;
  /** Call once the element is in the page. */
  start(): Promise<void>;
  focus(): void;
  /** True when closing would stop something the user started. */
  isBusy(): Promise<boolean>;
  state(): PaneState;
  /** Types text in, as a paste: nothing is sent off. Only where a program runs. */
  paste?(text: string): void;
  /** Stops the program and frees the terminal. */
  dispose(): void;
}

export function createTerminalPane(
  api: CliApi,
  target: Target,
  tool: Tool,
  onTitle: (title: string) => void,
  /** An earlier chat to go on with. */
  chat?: string,
): TerminalPane {
  const element = h("div", { class: "terminal-pane", testid: "terminal" });
  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: `${FONT}, Menlo, monospace`,
    fontSize: 13,
    lineHeight: 1.25,
    scrollback: 10_000,
    theme: terminalTheme,
  });
  const fit = new FitAddon();
  let id: number | null = null;
  let disposed = false;
  let ended = false;
  /** Pasted before the program was there to take it. */
  let held = "";
  const activity = createActivity();

  const send = createInputQueue(async (data) => {
    if (id !== null) await api.writeTerminal(id, data);
  });

  const notice = (text: string): void => term.write(`\r\n\x1b[90m[${text}]\x1b[0m\r\n`);

  async function open(): Promise<void> {
    let drawn = 0;
    ended = false;
    try {
      const opened = await api.openTerminal(
        target,
        tool,
        { rows: term.rows, cols: term.cols },
        {
          output: (bytes) => {
            activity.printed();
            term.write(bytes, () => {
              // Reported in larger steps: one request per small chunk would slow drawing down.
              drawn += bytes.length;
              if (drawn < 64 * 1024 || id === null) return;
              void api.terminalDrawn(id, drawn).catch(() => {});
              drawn = 0;
            });
          },
          exit: (code) => {
            id = null;
            ended = true;
            if (!disposed) notice(`Process ended with code ${code}. Press Enter to start again.`);
          },
        },
        chat,
      );
      if (disposed) {
        // Closed while it was starting.
        await api.closeTerminal(opened);
        return;
      }
      id = opened;
      if (held) term.paste(held);
      held = "";
      await api.resizeTerminal(id, { rows: term.rows, cols: term.cols });
    } catch (error) {
      ended = true;
      notice(`Could not start: ${String(error)}. Press Enter to try again.`);
    }
  }

  function resize(): void {
    // A hidden terminal has no size; fitting it would squeeze the program to one column.
    if (!disposed && element.clientWidth > 0 && element.clientHeight > 0) fit.fit();
  }

  // Only once a drag pauses: an agent draws its whole screen again for every new size.
  let resizing = 0;
  const observer = new ResizeObserver(() => {
    window.clearTimeout(resizing);
    resizing = window.setTimeout(resize, 80);
  });

  term.onData((data) => {
    activity.touched();
    if (id !== null) send(data);
    else if (data === "\r") void open();
  });
  term.onTitleChange(onTitle);
  term.onResize((size) => {
    activity.touched();
    if (id !== null) void api.resizeTerminal(id, size).catch(() => {});
  });
  term.attachCustomKeyEventHandler((event) => {
    const text = typedText(event);
    if (text !== null) {
      event.preventDefault();
      term.input(text);
      return false;
    }
    if (event.type !== "keydown" || event.isComposing) return true;
    if (event.metaKey && event.key === "c" && term.hasSelection()) {
      event.preventDefault();
      void navigator.clipboard.writeText(term.getSelection());
      return false;
    }
    const keys = cursorKeys(event) ?? newLineKey(event);
    if (keys === null) return true;
    event.preventDefault();
    term.input(keys);
    return false;
  });
  // Before xterm sees it: xterm pastes text only.
  element.addEventListener(
    "paste",
    (event) => {
      const image = pastedImage(event.clipboardData);
      if (!image) return;
      event.preventDefault();
      event.stopPropagation();
      void image
        .arrayBuffer()
        .then((buffer) => api.pasteImage(new Uint8Array(buffer)))
        .then((path) => term.paste(path))
        .catch((error) => notice(`Could not paste the image: ${String(error)}`));
    },
    true,
  );

  return {
    element,
    async start() {
      await loadFonts();
      if (disposed) return;
      term.loadAddon(fit);
      term.loadAddon(new Unicode11Addon());
      term.unicode.activeVersion = "11";
      term.open(element);
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        term.loadAddon(webgl);
      } catch {
        // xterm keeps its slower built-in renderer.
      }
      resize();
      observer.observe(element);
      term.focus();
      await open();
    },
    focus: () => term.focus(),
    async isBusy() {
      if (id === null) return false;
      return tool !== "shell" || api.terminalBusy(id);
    },
    state: () => (ended ? "ended" : activity.working() ? "working" : "idle"),
    paste(text) {
      if (id === null) held += text;
      else term.paste(text);
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      window.clearTimeout(resizing);
      if (id !== null) void api.closeTerminal(id).catch(() => {});
      term.dispose();
      element.remove();
    },
  };
}
