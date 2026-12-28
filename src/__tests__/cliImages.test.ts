// @vitest-environment jsdom
import type { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { CliApi, FoundFile } from "../cli/api";
import { createTerminalImages, type TerminalImages } from "../cli/images";
import { all, byId, click, maybe } from "./helpers";

let element: HTMLElement;
let rows: string[];
let modified: number;
let images: TerminalImages;
const readImage = vi.fn(async (_path: string) => new Uint8Array([1]).buffer);
const findFiles = vi.fn(async (_target: unknown, paths: string[]) =>
  paths.map((path): FoundFile | null => (/^\/tmp\/\w+\.png$/.test(path) ? { path, inside: null, modified } : null)),
);

beforeEach(() => {
  element = document.createElement("div");
  Object.defineProperty(element, "clientWidth", { configurable: true, value: 800 });
  document.body.replaceChildren(element);
  modified = 1;
  readImage.mockClear();
  findFiles.mockClear();
  const line = (text: string) => ({
    length: text.length,
    getCell: (x: number) => ({ getChars: () => text[x], getWidth: () => 1 }),
    translateToString: () => text,
  });
  const term = {
    focus: vi.fn(),
    rows: 8,
    buffer: { active: { viewportY: 0, getLine: (y: number) => (rows[y] === undefined ? undefined : line(rows[y])) } },
  };
  images = createTerminalImages({ readImage, findFiles } as unknown as CliApi, { spaceId: 1, project: null }, term as unknown as Terminal, element);
});
afterEach(() => images.dispose());

async function show(...next: string[]): Promise<void> {
  rows = next;
  images.look();
  await new Promise((resolve) => setTimeout(resolve, 480));
}
const names = (): string[] => all(element, "terminal-image").map((item) => item.title);

it("shows the images on screen, also of a path over two rows", async () => {
  await show("Look: /tmp/one.png and /tmp/none.gif", "  /tmp/tw", "  o.png", "no image");
  expect(names()).toEqual(["/tmp/one.png", "/tmp/two.png"]);
  expect(element.querySelector("img")!.src).toMatch(/^data:image\/png;base64,/);

  await show("something else");
  expect(names()).toEqual([]);
  expect(byId(element, "terminal-images").hidden).toBe(true);

  await show("/tmp/one.png");
  expect(names()).toEqual(["/tmp/one.png"]);
  expect(readImage).toHaveBeenCalledTimes(2);

  // The agent made the image again.
  modified = 2;
  await show("/tmp/one.png", "done");
  expect(readImage).toHaveBeenCalledTimes(3);
});

it("asks for nothing while the screen stays the same or names no image", async () => {
  await show("text only");
  expect(findFiles).not.toHaveBeenCalled();
  await show("/tmp/one.png");
  await show("/tmp/one.png");
  expect(findFiles).toHaveBeenCalledOnce();
});

it("enlarges with a click and shrinks with the next one or Escape", async () => {
  await show("/tmp/one.png");
  const small = byId(element, "terminal-image").querySelector("button")!;
  click(small);
  expect(byId(element, "terminal-image-large").textContent).toBe("/tmp/one.png");
  click(byId(element, "terminal-image-large"));
  expect(maybe(element, "terminal-image-large")).toBeNull();

  click(small);
  const reached = vi.fn();
  const input = document.createElement("textarea");
  input.addEventListener("keydown", reached);
  element.append(input);
  const escape = () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  escape();
  expect(maybe(element, "terminal-image-large")).toBeNull();
  expect(reached).not.toHaveBeenCalled();
  escape();
  expect(reached).toHaveBeenCalledOnce();
});

it("hides an image that is in the way, and leaves out one that cannot be read", async () => {
  readImage.mockRejectedValueOnce(new Error("too large"));
  await show("/tmp/bad.png", "/tmp/one.png");
  expect(names()).toEqual(["/tmp/one.png"]);
  click(element.querySelector<HTMLElement>(".terminal-image-hide")!);
  await show("/tmp/bad.png", "/tmp/one.png", "more");
  expect(names()).toEqual([]);
  expect(readImage).toHaveBeenCalledTimes(2);
});

it("lets go of the oldest pictures when there are many", async () => {
  const five = ["a", "b", "c", "d", "e"].map((name) => `/tmp/${name}.png`);
  for (modified = 1; modified <= 5; modified += 1) await show(...five, `${modified}`);
  expect(readImage).toHaveBeenCalledTimes(25);
  modified = 5;
  await show(...five);
  expect(readImage).toHaveBeenCalledTimes(25);
  modified = 1;
  await show(...five, "again");
  expect(readImage).toHaveBeenCalledTimes(30);
});
