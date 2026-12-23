// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import { createInputQueue, cursorKeys, newLineKey, pastedImage, typedText } from "../cli/input";
import { flush } from "./helpers";

const key = (name: string, init: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key: name, ...init });

describe("cursor shortcuts", () => {
  it("move by word with Option and to the ends of the line with Command", () => {
    expect(cursorKeys(key("ArrowLeft", { altKey: true }))).toBe("\x1bb");
    expect(cursorKeys(key("ArrowRight", { altKey: true }))).toBe("\x1bf");
    expect(cursorKeys(key("ArrowLeft", { metaKey: true }))).toBe("\x01");
    expect(cursorKeys(key("ArrowRight", { metaKey: true }))).toBe("\x05");
  });

  it("leave every other key to the terminal", () => {
    expect(cursorKeys(key("ArrowLeft"))).toBeNull();
    expect(cursorKeys(key("ArrowLeft", { altKey: true, shiftKey: true }))).toBeNull();
    expect(cursorKeys(key("ArrowUp", { metaKey: true }))).toBeNull();
    expect(cursorKeys(key("c", { metaKey: true }))).toBeNull();
  });
});

describe("Shift+Enter", () => {
  it("starts a new line instead of sending", () => {
    expect(newLineKey(key("Enter", { shiftKey: true }))).toBe("\x1b\r");
  });

  it("leaves Enter and its other shortcuts to the terminal", () => {
    expect(newLineKey(key("Enter"))).toBeNull();
    expect(newLineKey(key("Enter", { shiftKey: true, metaKey: true }))).toBeNull();
    expect(newLineKey(key("Enter", { shiftKey: true, ctrlKey: true }))).toBeNull();
    expect(newLineKey(key("Enter", { shiftKey: true, altKey: true }))).toBeNull();
    expect(newLineKey(key("A", { shiftKey: true }))).toBeNull();
  });
});

describe("Vietnamese input methods", () => {
  const press = (name: string, init: KeyboardEventInit = {}) => new KeyboardEvent("keypress", { key: name, ...init });

  it("deliver several letters typed as one key", () => {
    expect(typedText(press("ường"))).toBe("ường");
    expect(typedText(press("text"))).toBe("text");
  });

  it("leave single letters, Enter and shortcuts to the terminal", () => {
    expect(typedText(press("ế"))).toBeNull();
    expect(typedText(press("Enter"))).toBeNull();
    expect(typedText(press("ab", { ctrlKey: true }))).toBeNull();
    expect(typedText(key("Backspace"))).toBeNull();
  });
});

describe("input queue", () => {
  it("keeps the order and never sends two requests at once", async () => {
    const release: Array<() => void> = [];
    const send = vi.fn((_data: string) => new Promise<void>((resolve) => release.push(resolve)));
    const input = createInputQueue(send);

    input("đ");
    input("ư");
    input("ờng");
    expect(send.mock.calls).toEqual([["đ"]]);

    release[0]();
    await flush();
    expect(send.mock.calls).toEqual([["đ"], ["ường"]]);
  });

  it("keeps working after a failed request", async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error("closed")).mockResolvedValue(undefined);
    const input = createInputQueue(send);

    input("a");
    await flush();
    input("b");
    await flush();

    expect(send).toHaveBeenLastCalledWith("b");
  });
});

describe("pasted images", () => {
  const clipboard = (text: string, ...files: File[]) =>
    ({ getData: () => text, files }) as unknown as DataTransfer;
  const png = new File(["x"], "image.png", { type: "image/png" });

  it("are found when the clipboard has only an image", () => {
    expect(pastedImage(clipboard("", png))).toBe(png);
  });

  it("give way to text and ignore other files", () => {
    expect(pastedImage(clipboard("cell", png))).toBeNull();
    expect(pastedImage(clipboard("", new File(["x"], "a.txt", { type: "text/plain" })))).toBeNull();
    expect(pastedImage(null)).toBeNull();
  });
});
