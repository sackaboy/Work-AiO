// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Target } from "../cli/api";
import { createFilePane } from "../cli/editor";
import { configured, indentationFor, indentationOf } from "../cli/indentation";

const TARGET: Target = { spaceId: 1, project: null };
const spaces = (size: number) => ({ tabs: false, size });
const tabs = (size = 4) => ({ tabs: true, size });

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  // jsdom has no layout.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

/** A project with these files. */
function projectWith(files: Record<string, string>) {
  return {
    readFile: vi.fn(async (_target: Target, path: string) => {
      if (!(path in files)) throw "this file no longer exists";
      return { text: files[path], version: `v:${files[path]}` };
    }),
    listNames: vi.fn(async () => ({ files: Object.keys(files), types: [], endpoints: [] })),
  };
}

describe("The indentation of a text", () => {
  it("is what most of its lines go in by", () => {
    expect(indentationOf("a {\n  b {\n    c\n  }\n}\n")).toEqual(spaces(2));
    expect(indentationOf("a {\r\n    b {\r\n        c\r\n    }\r\n}\r\n")).toEqual(spaces(4));
    expect(indentationOf("a {\n\tb {\n\t\tc\n\t}\n}\n")).toEqual(tabs());
  });

  it("is not that of comments or of lines that go on", () => {
    const wrapped = (unit: string) =>
      `interface A {\n${`\n${unit}/**\n${unit} * Text.\n${unit} */\n${unit}B find(\n${unit.repeat(3)}int a,\n${unit.repeat(3)}int b);\n`.repeat(3)}}\n`;
    expect(indentationOf(wrapped("    "))).toEqual(spaces(4));
    expect(indentationOf(wrapped("  "))).toEqual(spaces(2));
    expect(indentationOf("class A {\n    b = c\n            .d()\n                    .e()\n}\n")).toEqual(spaces(4));
    expect(indentationOf("a {\n        b {\n                c\n")).toEqual(spaces(8));
    expect(indentationOf("def a(b,\n      c):\n    d\n    if e:\n        f\n")).toEqual(spaces(4));
  });

  it("is not known without lines that go in", () => {
    expect(indentationOf("")).toBeNull();
    expect(indentationOf("a\n\n   \nb\n")).toBeNull();
  });
});

describe("An .editorconfig", () => {
  const read = (text: string, path: string) => configured([{ folder: "", text }], path);

  it("says it for the files that a section is about", () => {
    const text = "# all\nroot = true\n[*]\nindent_style = space\nindent_size = 4\n[*.{ts,tsx}]\nindent_size=2\n[Makefile]\nindent_style = tab\n[/lib/**.js]\nindent_size = 8\n";
    expect(read(text, "src/a/App.java")).toEqual({ tabs: false, size: 4 });
    expect(read(text, "src/a/App.tsx")).toEqual({ tabs: false, size: 2 });
    expect(read(text, "Makefile")).toEqual({ tabs: true, size: 4 });
    expect(read(text, "lib/a/b.js")).toEqual({ tabs: false, size: 8 });
    expect(read(text, "src/lib/b.js")).toEqual({ tabs: false, size: 4 });
  });

  it("knows the width of tabs, and what is unset", () => {
    expect(read("[*]\nindent_style = tab\ntab_width = 8\n", "a.go")).toEqual({ tabs: true, size: 8 });
    expect(read("[*]\nindent_size = tab\ntab_width = 3\n", "a.go")).toEqual({ tabs: true, size: 3 });
    expect(read("[*]\nindent_style = space\nindent_size = 4\n[*.md]\nindent_size = unset\n", "a.md")).toEqual({ tabs: false });
    expect(read("[*.{ts]\nindent_size = 4\n[*.py]\nindent_size = 4\n", "a.ts")).toEqual({});
  });

  it("that is closer goes first, and a root ends the search", () => {
    const outer = { folder: "", text: "[*]\nindent_style = space\nindent_size = 4\n" };
    expect(configured([outer, { folder: "web", text: "[*.ts]\nindent_size = 2\n" }], "web/a.ts")).toEqual({ tabs: false, size: 2 });
    expect(configured([outer, { folder: "web", text: "root = true\n[*]\nindent_size = 2\n" }], "web/a.ts")).toEqual({ size: 2 });
  });
});

describe("The indentation for a file", () => {
  const of = (files: Record<string, string>, path: string, text = files[path] ?? "") => {
    const api = projectWith(files);
    return { api, found: indentationFor(api as unknown as CliApi, TARGET, path, text) };
  };

  it("comes from .editorconfig before the file itself", async () => {
    const text = "a:\n  b\n";
    expect(await of({ ".editorconfig": "[*]\nindent_style = space\nindent_size = 4\n" }, "src/a.ts", text).found).toEqual(spaces(4));
    expect(await of({ "src/.editorconfig": "[*]\nindent_size = 8\n" }, "src/a.ts", "a:\n\tb\n").found).toEqual(tabs(8));
  });

  it("comes from the file, without looking at the others", async () => {
    const { api, found } = of({ "b.ts": "a\n    b\n" }, "a.ts", "a\n  b\n");
    expect(await found).toEqual(spaces(2));
    expect(api.listNames).not.toHaveBeenCalled();
  });

  it("comes from the closest files of its kind when the file does not say", async () => {
    const two = "a\n  b\n";
    const four = "a\n    b\n";
    const files: Record<string, string> = { "web/src/a.ts": four, "web/src/b.ts": four, "web/c.ts": two, "web/src/new.ts": "", "web/src/a.css": two };
    for (let index = 0; index < 20; index += 1) files[`other/${index}.ts`] = two;
    // Of the ten closest: two with four spaces next to it, and eight more with two.
    expect(await of(files, "web/src/new.ts").found).toEqual(spaces(2));
    expect(await of({ "a.ts": four, "b.ts": four, "c.ts": two, "d.css": two }, "new.ts").found).toEqual(spaces(4));
  });

  it("is that of the code style when nothing says it, else what is usual for the language", async () => {
    const usual = { "a.go": tabs(), Makefile: tabs(), "a.java": spaces(2), "a.kt": spaces(4), "a.rs": spaces(4), "a.ts": spaces(2), "a.txt": spaces(2) };
    for (const [path, expected] of Object.entries(usual)) expect(await of({}, path).found).toEqual(expected);
  });
});

describe("Tab in the editor", () => {
  async function openEditor(files: Record<string, string>, path: string, readOnly = false) {
    const pane = createFilePane(projectWith(files) as unknown as CliApi, TARGET, path, () => {}, () => {}, undefined, undefined, undefined, readOnly);
    document.body.append(pane.element);
    await pane.start();
    const view = EditorView.findFromDOM(pane.element)!;
    /** Returns whether the editor took the key, so that the focus stays. */
    const press = (key: string, shiftKey = false): boolean => {
      const event = new KeyboardEvent("keydown", { key, shiftKey, keyCode: { Tab: 9, Enter: 13 }[key], bubbles: true, cancelable: true });
      view.contentDOM.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const select = (anchor: number, head = anchor) => view.dispatch({ selection: { anchor, head } });
    return { pane, view, press, select, text: () => view.state.sliceDoc() };
  }

  it("goes to the next stop, and back with Shift", async () => {
    const { press, select, text } = await openEditor({ "a.txt": "a\n    b\nx" }, "a.txt");
    select(9);
    expect(press("Tab")).toBe(true);
    expect(text()).toBe("a\n    b\nx   ");
    select(0);
    press("Tab");
    expect(text()).toBe("    a\n    b\nx   ");
    expect(press("Tab", true)).toBe(true);
    expect(text()).toBe("a\n    b\nx   ");
  });

  it("moves all selected lines", async () => {
    const { press, select, text } = await openEditor({ "a.txt": "a\n  b\nc" }, "a.txt");
    select(0, 7);
    press("Tab");
    expect(text()).toBe("  a\n    b\n  c");
    press("Tab", true);
    expect(text()).toBe("a\n  b\nc");
  });

  it("writes tabs where the project has them", async () => {
    const { view, press, text } = await openEditor({ ".editorconfig": "[*]\nindent_style = tab\ntab_width = 8\n", "a.txt": "" }, "a.txt");
    press("Tab");
    expect(text()).toBe("\t");
    expect(view.state.tabSize).toBe(8);
  });

  it("indents a new line by the same", async () => {
    const { press, select, text } = await openEditor({ "a.json": '{\n    "a": {}\n}' }, "a.json");
    select(1);
    press("Enter");
    expect(text()).toBe('{\n    \n    "a": {}\n}');
  });

  it("follows a file that gets another name", async () => {
    const { pane, press, text } = await openEditor({ "a.ts": "" }, "a.ts");
    pane.move("a.go");
    await vi.waitFor(() => {
      press("Tab");
      expect(text()).toMatch(/\t$/);
    });
  });

  it("does nothing to code that is only to read", async () => {
    const { press, text } = await openEditor({ "a.txt": "a" }, "a.txt", true);
    expect(press("Tab")).toBe(false);
    expect(text()).toBe("a");
  });
});
