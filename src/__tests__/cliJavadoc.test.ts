// @vitest-environment jsdom
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { docView, renderDoc, showDocs } from "../cli/javadoc";
import { all, click } from "./helpers";

beforeEach(() => {
  document.body.innerHTML = "";
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

const openUrl = vi.fn();
const html = (comment: string): string => renderDoc(comment, openUrl).innerHTML;
const comment = (...lines: string[]): string => `/**\n${lines.map((line) => ` * ${line}\n`).join("")} */`;

describe("A doc comment", () => {
  it("shows its markup and its tags", () => {
    const shown = renderDoc(
      comment(
        "Finds <b>orders</b> &amp; more.",
        "<p>See {@link java.util.List#of(Object) the list} and {@code a < b && c}.",
        "",
        "@param <T> the type",
        "@param id  the {@code id},",
        "           over two lines",
        "@return an order",
        "@throws java.io.IOException when it fails",
        "@see java.util.Map#get(Object)",
        "@custom something",
      ),
      openUrl,
    );
    expect(shown.querySelector("b")!.textContent).toBe("orders");
    expect(shown.textContent).toContain("Finds orders & more.");
    expect(Array.from(shown.querySelectorAll("p code"), (code) => code.textContent)).toEqual(["the list", "a < b && c"]);
    expect(Array.from(shown.querySelectorAll("dt"), (title) => title.textContent)).toEqual(["Parameters", "Returns", "Throws", "See also", "@custom"]);
    const items = Array.from(shown.querySelectorAll("dd"), (item) => item.textContent!.replace(/\s+/g, " ").trim());
    expect(items).toEqual(["<T> – the type", "id – the id, over two lines", "an order", "IOException – when it fails", "Map.get(Object)", "something"]);
  });

  it("keeps code as it is, also with brackets and annotations in it", () => {
    const shown = renderDoc(comment("<pre>{@code", "@Service", "class A { List<String> b; }", "}</pre>", "@since 1.2"), openUrl);
    expect(shown.querySelector("pre")!.textContent).toBe("@Service\nclass A { List<String> b; }\n");
    expect(shown.querySelector("dd")!.textContent).toBe("1.2");
  });

  it("is Markdown after three slashes", () => {
    const shown = renderDoc("  /// Has **bold** and `code`, see [List#of].\n  ///\n  /// - one\n  /// - two\n  ///\n  /// @return a value", openUrl);
    expect(shown.querySelector("strong")!.textContent).toBe("bold");
    expect(Array.from(shown.querySelectorAll("p code"), (code) => code.textContent)).toEqual(["code", "List.of"]);
    expect(shown.querySelectorAll("li")).toHaveLength(2);
    expect(shown.querySelector("dd")!.textContent!.trim()).toBe("a value");
  });

  it("never brings in markup that could run or load something", () => {
    for (const make of [(text: string) => comment(text), (text: string) => `/// ${text}`]) {
      const shown = html(
        make('<script>alert(1)</script><img src="https://x.test/a.png" alt="A picture" onerror="alert(1)"><iframe src="https://x.test"></iframe><a href="javascript:alert(1)" onclick="alert(1)">bad</a><p style="position:fixed" onclick="x()">text</p><svg onload="alert(1)"><text>s</text></svg>'),
      );
      expect(shown).not.toMatch(/script|iframe|onerror|onclick|onload|style|svg|<img|javascript/i);
      expect(shown).toContain("A picture");
      expect(shown).toContain("bad");
    }
  });

  it("opens links in the browser and nowhere else", () => {
    const shown = renderDoc(comment('<a href="https://example.test/a">A</a> <a href="#there">B</a>'), openUrl);
    const links = shown.querySelectorAll<HTMLElement>("a");
    expect(links).toHaveLength(1);
    expect(links[0].hasAttribute("href")).toBe(false);
    click(links[0]);
    expect(openUrl).toHaveBeenCalledExactlyOnceWith("https://example.test/a");
  });

  it("can be broken without breaking the rest", () => {
    expect(renderDoc("/** {@code never closed */", openUrl).textContent).toContain("never closed");
    expect(renderDoc("/** <b>open <i>tags */", openUrl).textContent!.trim()).toBe("open tags");
    expect(renderDoc("/***/", openUrl).textContent).toBe("");
  });
});

describe("Doc comments in the editor", () => {
  const TEXT = `package a;\n\n/** The shop. */\nclass Shop {\n  /* no doc */\n  int a; /** behind code */\n  /// first\n  /// second\n  void open() {}\n}\n`;

  async function open(isOn: boolean) {
    const java = await LanguageDescription.matchFilename(languages, "A.java")!.load();
    const view = new EditorView({ state: EditorState.create({ doc: TEXT, extensions: [java, docView(isOn, openUrl)] }), parent: document.body });
    const docs = () => all(document.body, "doc").map((doc) => doc.textContent!.trim());
    return { view, docs };
  }

  it("are shown as they are meant to be read when that is on", async () => {
    const { view, docs } = await open(false);
    expect(docs()).toEqual([]);
    showDocs(view, true);
    expect(docs()).toEqual(["The shop.", "first\nsecond"]);
    showDocs(view, false);
    expect(docs()).toEqual([]);
    expect(view.state.doc.toString()).toBe(TEXT);
  });

  it("are shown as written where the cursor is", async () => {
    const { view, docs } = await open(true);
    all(document.body, "doc")[0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    expect(docs()).toEqual(["first\nsecond"]);
    view.dispatch({ changes: { from: TEXT.indexOf("shop"), insert: "big " } });
    view.dispatch({ selection: { anchor: 0 } });
    expect(docs()).toEqual(["The big shop.", "first\nsecond"]);
  });
});
