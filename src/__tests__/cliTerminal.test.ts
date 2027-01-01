// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { CliApi } from "../cli/api";
import { createTerminalPane } from "../cli/terminal";
import { flush } from "./helpers";

/** What the terminals do with a key, the newest last. */
const keys = vi.hoisted(() => [] as Array<(data: string) => void>);

// xterm cannot draw where the tests run. Only what it passes on matters here.
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    unicode = { activeVersion: "" };
    private listener: (data: string) => void = () => {};
    onData(listener: (data: string) => void) {
      this.listener = listener;
      keys.push(listener);
    }
    paste(text: string) {
      this.listener(text);
    }
    loadAddon() {}
    open() {}
    focus() {}
    write() {}
    dispose() {}
    onRender() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
    onTitleChange() {}
    onResize() {}
    attachCustomKeyEventHandler() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("@xterm/addon-unicode11", () => ({ Unicode11Addon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    onContextLoss() {}
  },
}));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  Object.defineProperty(document, "fonts", { configurable: true, value: { load: async () => [] } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "fonts");
});

it("types in what was pasted while the program was still starting, once", async () => {
  let opened: (id: number) => void = () => {};
  const writeTerminal = vi.fn(async () => {});
  const api = {
    openTerminal: () => new Promise<number>((resolve) => (opened = resolve)),
    resizeTerminal: async () => {},
    writeTerminal,
    closeTerminal: async () => {},
  } as unknown as CliApi;
  const pane = createTerminalPane(api, { spaceId: 1, project: null }, "claude", () => {});

  pane.paste!(" a.ts:1 ");
  void pane.start();
  await flush();
  pane.paste!(" b.ts:2 ");
  expect(writeTerminal).not.toHaveBeenCalled();

  opened(7);
  await flush();
  expect(writeTerminal.mock.calls).toEqual([[7, " a.ts:1  b.ts:2 "]]);

  pane.paste!(" c.ts:3 ");
  await flush();
  expect(writeTerminal.mock.calls.slice(1)).toEqual([[7, " c.ts:3 "]]);
  pane.dispose();
});

it("starts one program however often Enter is pressed", async () => {
  let opened: (id: number) => void = () => {};
  const openTerminal = vi.fn(() => new Promise<number>((resolve) => (opened = resolve)));
  const api = { openTerminal, resizeTerminal: async () => {}, writeTerminal: async () => {}, closeTerminal: async () => {} };
  const pane = createTerminalPane(api as unknown as CliApi, { spaceId: 1, project: null }, "claude", () => {});
  void pane.start();
  await flush();
  keys.at(-1)!("\r");
  keys.at(-1)!("\r");
  await flush();
  expect(openTerminal).toHaveBeenCalledOnce();
  opened(7);
  await flush();
  pane.dispose();
});
