// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CliApi, Target } from "../cli/api";
import {
  chooseStyle,
  chosenStyle,
  dropStyle,
  GOOGLE,
  importStyle,
  indentsFor,
  setFollowsFiles,
  setIndents,
  styleNames,
  styleXml,
} from "../cli/codeStyle";
import { createCodeStylePage } from "../cli/codeStyleSettings";
import { createFilePane, samePlace } from "../cli/editor";
import { all, byId, click, flush, maybe } from "./helpers";

const TARGET: Target = { spaceId: 1, project: null };
const JAVA = { size: 2, continuation: 4, tabWidth: 2, tabs: false };
const styleOf = (name: string, inside: string): string => `<code_scheme name="${name}" version="173">${inside}</code_scheme>`;
const javaOf = (options: string): string => `<codeStyleSettings language="JAVA"><indentOptions>${options}</indentOptions></codeStyleSettings>`;
const option = (name: string, value: unknown): string => `<option name="${name}" value="${value}" />`;

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
  // jsdom has no layout.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

describe("Code styles", () => {
  it("start with the one of Google", () => {
    expect(chosenStyle()).toBe(GOOGLE);
    expect(indentsFor("src/A.java")).toEqual(JAVA);
    expect(indentsFor("a.go")!.tabs).toBe(true);
    expect(indentsFor("a.txt")).toBeNull();
  });

  it("are imported from what IntelliJ exports, with all that is in them", () => {
    expect(importStyle(styleOf("Team", option("RIGHT_MARGIN", 120) + javaOf(option("CONTINUATION_INDENT_SIZE", 4))))).toBe("Team");
    expect(chosenStyle()).toBe("Team");
    expect(styleXml()).toContain('name="RIGHT_MARGIN" value="120"');
    // What is not in the file is what it is in IntelliJ.
    expect(indentsFor("A.java")).toEqual({ size: 4, continuation: 4, tabWidth: 4, tabs: false });

    const project = `<component name="ProjectCodeStyleConfiguration">${styleOf("Project", javaOf(option("USE_TAB_CHARACTER", true)))}</component>`;
    importStyle(project);
    expect(indentsFor("A.java")!.tabs).toBe(true);
    expect(styleXml()).toMatch(/^<code_scheme/);
    // Those that are there already stay.
    expect(importStyle(styleOf("Team", ""))).toBe("Team (2)");
    expect(styleNames()).toEqual([GOOGLE, "Team", "Project", "Team (2)"]);
  });

  it("are not taken from other files", () => {
    for (const text of ["", "{}", "<a>", '<profiles version="12"><profile name="Eclipse"/></profiles>']) {
      expect(() => importStyle(text)).toThrow();
    }
    expect(styleNames()).toEqual([GOOGLE]);
  });

  it("can be changed and taken back, without losing the rest", () => {
    setIndents("JAVA", { size: 3, continuation: 6, tabWidth: 8, tabs: true });
    setIndents("kotlin", { size: 2, continuation: 4, tabWidth: 2, tabs: false });
    expect(indentsFor("A.java")).toEqual({ size: 3, continuation: 6, tabWidth: 8, tabs: true });
    expect(indentsFor("A.kt")!.size).toBe(2);
    expect(styleXml()).toContain("METHOD_CALL_CHAIN_WRAP");
    dropStyle(GOOGLE);
    expect(indentsFor("A.java")).toEqual(JAVA);

    importStyle(styleOf("Team", ""));
    dropStyle("Team");
    expect(styleNames()).toEqual([GOOGLE]);
    expect(chosenStyle()).toBe(GOOGLE);
  });
});

describe("The page in the settings", () => {
  function openPage() {
    const changed = vi.fn();
    const root = createCodeStylePage(changed);
    document.body.append(root);
    const row = (language: string) => all(root, "style-language").find((item) => item.dataset.id === language)!;
    const input = (language: string, key: string) => row(language).querySelector<HTMLInputElement>(`[data-key="${key}"]`)!;
    const enter = (element: HTMLInputElement, value: string) => {
      element.value = value;
      element.dispatchEvent(new Event("change"));
    };
    const importFile = async (text: string) => {
      const file = byId<HTMLInputElement>(root, "style-file");
      Object.defineProperty(file, "files", { value: [{ text: async () => text }], configurable: true });
      file.dispatchEvent(new Event("change"));
      await flush();
    };
    return { root, changed, input, enter, importFile };
  }

  it("changes the indentation of a language", () => {
    const { root, changed, input, enter } = openPage();
    expect(input("JAVA", "size").value).toBe("2");
    expect(maybe(root, "style-drop")).toBeNull();
    enter(input("JAVA", "size"), "4");
    expect(indentsFor("A.java")).toEqual({ ...JAVA, size: 4 });
    expect(changed).toHaveBeenCalledOnce();
    enter(input("JAVA", "size"), "0");
    expect(input("JAVA", "size").value).toBe("4");

    expect(byId(root, "style-drop").textContent).toBe("Restore defaults");
    click(byId(root, "style-drop"));
    expect(input("JAVA", "size").value).toBe("2");
  });

  it("imports a style, and says when it cannot", async () => {
    const { root, input, importFile } = openPage();
    await importFile("<html/>");
    expect(byId(root, "style-error").hidden).toBe(false);
    expect(byId(root, "style-error").textContent).toContain("not a code style");
    await importFile(styleOf("Team", ""));
    expect(byId(root, "style-error").hidden).toBe(true);
    expect(byId<HTMLSelectElement>(root, "style-choice").value).toBe("Team");
    expect(input("JAVA", "size").value).toBe("4");
    click(byId(root, "style-drop"));
    expect(byId<HTMLSelectElement>(root, "style-choice").value).toBe(GOOGLE);
  });
});

describe("The editor", () => {
  async function openEditor(text: string, formatted: string | (() => Promise<string>), files: Record<string, string> = {}, readOnly = false) {
    const api = {
      readFile: vi.fn(async (_target: Target, path: string) => {
        const found = { "A.java": text, ...files }[path];
        if (found === undefined) throw "this file no longer exists";
        return { text: found, version: `v:${found}` };
      }),
      listNames: async () => ({ files: ["A.java", ...Object.keys(files)], types: [], endpoints: [] }),
      formatCode: vi.fn(async (..._given: unknown[]) => (typeof formatted === "string" ? formatted : formatted())),
    };
    const pane = createFilePane(api as unknown as CliApi, TARGET, "A.java", () => {}, () => {}, undefined, undefined, undefined, readOnly);
    document.body.append(pane.element);
    await pane.start();
    const view = EditorView.findFromDOM(pane.element)!;
    return { api, pane, view, text: () => view.state.sliceDoc(), status: () => byId(pane.element, "editor-status").textContent };
  }

  it("reformats what is on screen, as an edit that can be undone", async () => {
    const { api, pane, view, text, status } = await openEditor("class A{\r\nint b;\r\n}\r\n", "class A {\n\n  int b;\n}\n");
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf("b;") } });
    // On a Mac this types "¬".
    const press = new KeyboardEvent("keydown", { key: "¬", keyCode: 76, ctrlKey: true, altKey: true, bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    expect(status()).toBe("Reformatting…");
    await flush();
    expect(api.formatCode).toHaveBeenCalledWith(TARGET, "A.java", "class A{\r\nint b;\r\n}\r\n", styleXml());
    expect(text()).toBe("class A {\r\n\r\n  int b;\r\n}\r\n");
    expect(view.state.sliceDoc(view.state.selection.main.head).startsWith("b;")).toBe(true);
    expect(await pane.isBusy()).toBe(true);
    undo(view);
    expect(text()).toBe("class A{\r\nint b;\r\n}\r\n");
  });

  it("says when there is nothing to do, or why it could not", async () => {
    const same = await openEditor("class A {}\n", "class A {}\n");
    await same.pane.reformat();
    expect(same.status()).toBe("Nothing to reformat");
    expect(await same.pane.isBusy()).toBe(false);

    const failing = await openEditor("a", () => Promise.reject("Reformatting needs IntelliJ IDEA"));
    await failing.pane.reformat();
    expect(failing.status()).toBe("Reformatting needs IntelliJ IDEA");
    expect(failing.text()).toBe("a");
  });

  it("keeps what was typed while it was reformatted", async () => {
    let done = (_text: string): void => {};
    const { pane, view, text, status } = await openEditor("a", () => new Promise((resolve) => (done = resolve)));
    const work = pane.reformat();
    view.dispatch({ changes: { from: 1, insert: "b" } });
    done("formatted");
    await work;
    expect(text()).toBe("ab");
    expect(status()).toContain("was edited");
  });

  it("does not reformat code that is only to read", async () => {
    const { api, pane } = await openEditor("a", "b", {}, true);
    await pane.reformat();
    expect(api.formatCode).not.toHaveBeenCalled();
  });

  it("takes a changed style, for files that do not say how they go in", async () => {
    const fresh = await openEditor("class A {}", "");
    expect(fresh.view.state.tabSize).toBe(2);
    setIndents("JAVA", { ...JAVA, size: 3 });
    fresh.pane.refreshStyle();
    await vi.waitFor(() => expect(fresh.view.state.tabSize).toBe(3));

    const four = await openEditor("class A {\n    int b;\n}\n", "");
    expect(four.view.state.tabSize).toBe(4);
    setFollowsFiles(false);
    four.pane.refreshStyle();
    await vi.waitFor(() => expect(four.view.state.tabSize).toBe(3));
  });

  it("goes by .editorconfig unless the style turns that off", async () => {
    const files = { ".editorconfig": "[*]\nindent_style = space\nindent_size = 8\n" };
    expect((await openEditor("", "", files)).view.state.tabSize).toBe(8);
    importStyle(styleOf("Team", `<editorconfig>${option("ENABLED", false)}</editorconfig>`));
    expect((await openEditor("", "", files)).view.state.tabSize).toBe(4);
    chooseStyle(GOOGLE);
    expect((await openEditor("", "", files)).view.state.tabSize).toBe(8);
  });

  it("finds the cursor back behind the same code", () => {
    expect(samePlace("a{b}", 2, "a {\n  b\n}")).toBe(3);
    expect(samePlace("a{ b}", 3, "a {\n  b\n}")).toBe(6);
    expect(samePlace("a b", 0, "  a b")).toBe(0);
    expect(samePlace("ab", 2, "a")).toBe(1);
  });
});
