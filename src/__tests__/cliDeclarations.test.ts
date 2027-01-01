// @vitest-environment jsdom
import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";

import { declaredAt, usagesIn } from "../cli/declarations";
import { symbolAt } from "../cli/navigation";

/** `«name»` is what is clicked, and `‹name›` where that has to lead. */
async function stateOf(file: string, marked: string): Promise<{ state: EditorState; from: number; name: string; wanted: number | null }> {
  const plain = marked.replace(/[«»‹›]/g, "");
  const placeOf = (mark: string): number | null => {
    const at = marked.indexOf(mark);
    return at < 0 ? null : marked.slice(0, at).replace(/[«»‹›]/g, "").length;
  };
  const support = await LanguageDescription.matchFilename(languages, file)!.load();
  const name = /«‹?([^»›]+)/.exec(marked)![1];
  return { state: EditorState.create({ doc: plain, extensions: support }), from: placeOf("«")!, name, wanted: placeOf("‹") };
}

async function check(file: string, marked: string): Promise<void> {
  const { state, from, name, wanted } = await stateOf(file, marked);
  const found = declaredAt(state, from, name);
  expect(found && state.doc.line(found.line).from + found.column - 1, marked).toBe(wanted);
}

const inClass = (code: string): string => `class A {\n  Dto dto;\n  void other(Other dto) {}\n${code}\n}\n`;

describe("The declaration of a variable in Java", () => {
  it.each([
    ["a parameter", "void m(final Dto ‹dto›) {\n if (S.X.equals(«dto».getStatus())) {}\n}"],
    ["a parameter on a line of its own", "void m(\n  Dto ‹dto›,\n  int b) { use(«dto»); }"],
    ["the closest one above", "void m() { { Dto dto = a; } Dto ‹dto› = b; run(() -> { use(«dto»); }); }"],
    ["not one that is in another block", "void m(Dto ‹dto›) { { int x; } for (Dto x : dtos) {} use(«dto»); }"],
    ["a parameter without a type", "void m() { list.map(‹x› -> «x».get()); }"],
    ["one of several parameters", "void m() { list.map((a, ‹b›) -> { return «b»; }); }"],
    ["the parameter of the inner function", "void m() { a.map(x -> b.map(‹x› -> «x»)); }"],
    ["a loop", "void m() { for (var ‹row› : rows) { use(«row»); } }"],
    ["a counter", "void m() { for (int ‹i› = 0; «i» < 3; i++) {} }"],
    ["a resource", "void m() { try (var ‹in› = open()) { «in».read(); } }"],
    ["an exception", "void m() { try {} catch (IOException | Error ‹e›) { throw «e»; } }"],
    ["a pattern", "void m(Object o) { if (o instanceof Dto ‹d› && «d».ok()) {} }"],
    ["a pattern that is used below", "void m(Object o) { if (!(o instanceof Dto ‹d›)) return; «d».ok(); }"],
    ["a pattern of a switch", "int m(Object o) { return switch (o) { case Dto ‹d› -> «d».size(); default -> 0; }; }"],
    ["a field below", "int m() { return «total»; }\n private final int ‹total› = 1;"],
    ["a constructor", "A(int ‹size›) { this.size = «size»; }"],
    ["itself", "void m() { int «‹size›» = 1; }"],
    ["nothing for a method", "int size;\n void m() { «size»(); }"],
    ["nothing for one that is only known elsewhere", "void a(int far) {}\n void m() { use(«far»); }"],
    ["nothing for the name in an annotation", "String name;\n @Column(«name» = \"x\") String b;"],
  ])("is %s", async (_name, code) => check("A.java", inClass(code)));

  it("is the part of a record", async () => check("A.java", "record A(int ‹size›) {\n  int twice() { return «size» * 2; }\n}"));
});

describe("The declaration of a variable in TypeScript", () => {
  it.each([
    ["a parameter", "const b = 1;\nfunction f(a: number, { b: ‹c› }: X) { return «c»; }"],
    ["a function below", "const run = () => «go»();\nfunction ‹go›() {}"],
    ["not a parameter of a type", "const ‹path› = 1;\nfunction f(load: (path: string) => void) { load(«path»); }"],
    ["the inner one", "const x = 1;\nitems.map((‹x›) => { return «x»; });"],
    ["a loop", "for (const ‹k› of l) { use(«k»); }"],
    ["nothing for what is imported", 'import { start } from "./a";\n«start»();'],
    ["nothing for a property", "const size = 1;\nlist.«size»;"],
  ])("is %s", async (_name, code) => check("a.ts", code));
});

describe("The uses of a variable", () => {
  it("are only those that mean it", async () => {
    const marked = "class A {\n  void a(int id) { use(id); }\n  void b(int «‹id›») {\n    use(x.id, 1);\n    use(this, id);\n  }\n}\n";
    const { state, from, name } = await stateOf("A.java", marked);
    const declared = declaredAt(state, from, name)!;
    expect(declared.scope).toEqual({ from: 3, to: 6 });
    expect(usagesIn(state.doc.toString(), "A.java", name, declared)).toEqual([{ path: "A.java", line: 5, column: 15, text: "use(this, id);" }]);
  });
});

describe("The name that is clicked", () => {
  const at = async (file: string, marked: string) => {
    const { state, from } = await stateOf(file, marked);
    return symbolAt(new EditorView({ state }), from);
  };

  it.each([
    ["dto.«getA»()", "dto"],
    ["dto.getA().«getB»()", ""],
    ["Dto.builder()\n      .«name»(1)", ""],
    ["Dto\n      .«builder»()", "Dto"],
    ["map(Dto::«getA»)", "Dto"],
    ["«run»()", null],
  ])("knows what is before it: %s", async (code, qualifier) => {
    expect((await at("A.java", `class A { void m() { ${code}; } }`))?.qualifier).toBe(qualifier);
  });

  it("is no object of what is spread", async () => {
    expect((await at("a.ts", "const b = { ...«a» };"))?.qualifier).toBeNull();
  });

  it("is none for the words of the language, except those that stand for a type", async () => {
    expect(await at("A.java", "class A { void m() { «return»; } }")).toBeNull();
    expect(await at("A.java", "class A { «int» a; }")).toBeNull();
    expect(await at("A.java", "class A { void m() { «var» a = b(); } }")).toMatchObject({ isWord: true });
    expect(await at("A.java", "class A { void m() { «this».a(); } }")).toMatchObject({ isWord: true });
  });
});
