import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

import type { Hit } from "./api";

type Tree = NonNullable<ReturnType<typeof ensureSyntaxTree>>;
type Node = Tree["topNode"];

/** Where a variable, a parameter or a field of the same file is declared. */
export interface Declared {
  line: number;
  column: number;
  /** The lines that know it. Null when other files can know it too. */
  scope: { from: number; to: number } | null;
}

/** What the tree of a language calls these things. */
interface Grammar {
  /** The name of a variable where it is used, and where it is declared. */
  use: string;
  definition: string;
  /** What a definition is directly in when it is a variable. Null is anything. */
  variables: Set<string> | null;
  /** What is around a name that is no variable. */
  others: Set<string>;
  /** What knows a variable that is declared in it. */
  scopes: Set<string>;
  /** Of these, the ones whose variables other files can use. */
  open: Set<string>;
  /** Where the order does not matter: a variable can be used above its declaration. */
  unordered: Set<string> | null;
}

const words = (text: string): Set<string> => new Set(text.split(" "));

const JAVA: Grammar = {
  use: "Identifier",
  definition: "Definition",
  variables: words(
    "VariableDeclarator FormalParameter SpreadParameter LambdaExpression InferredParameters ForSpec Resource CatchFormalParameter TypePattern InferredPattern RecordComponent EnumConstant",
  ),
  others: words("MethodName ElementValuePair LabeledStatement BreakStatement ContinueStatement ScopedIdentifier"),
  scopes: words(
    "Block ConstructorBody LambdaExpression MethodDeclaration ConstructorDeclaration ForStatement EnhancedForStatement TryWithResourcesStatement CatchClause SwitchRule SwitchBlock ClassBody InterfaceBody EnumBody AnnotationTypeBody RecordDeclaration",
  ),
  open: words("ClassBody InterfaceBody EnumBody AnnotationTypeBody RecordDeclaration"),
  unordered: words("ClassBody InterfaceBody EnumBody AnnotationTypeBody RecordDeclaration"),
};

const SCRIPT: Grammar = {
  use: "VariableName",
  definition: "VariableDefinition",
  variables: null,
  others: words("ImportGroup"),
  scopes: words("Block ArrowFunction FunctionDeclaration FunctionExpression MethodDeclaration ForStatement CatchClause SwitchBody StaticBlock Script SingleExpression"),
  open: words("Script SingleExpression"),
  unordered: null,
};

/** Longer files are left to the search. */
const PARSE_MS = 200;

/** What knows the variable, or null when that is unknown. */
function scopeOf(definition: Node, { scopes }: Grammar): Node | null {
  const { parent } = definition;
  // The name of a function or class is known around it.
  let node = parent && /^(Function|Class)Declaration$/.test(parent.name) ? parent.parent : parent;
  for (; node; node = node.parent) {
    // Also in a type, such as `(path: string) => void`.
    if (node.name === "ParamList") return node.parent;
    if (scopes.has(node.name)) return node;
  }
  return null;
}

/** Null when the name at `from` is no variable that this file declares, or in a language that is not known here. */
export function declaredAt(state: EditorState, from: number, name: string): Declared | null {
  const tree = ensureSyntaxTree(state, state.doc.length, PARSE_MS);
  if (!tree) return null;
  const used = tree.resolveInner(from, 1);
  const grammar = [JAVA, SCRIPT].find(({ use, definition }) => used.name === use || used.name === definition);
  const around = used.parent;
  if (!grammar || !around || state.sliceDoc(used.from, used.to) !== name) return null;
  const isDeclaration = used.name === grammar.definition;
  if (isDeclaration && grammar.variables && !grammar.variables.has(around.name)) return null;
  // Of `name = "x"` in an annotation, only the first is no variable.
  if (!isDeclaration && grammar.others.has(around.name) && (around.name !== "ElementValuePair" || used.from === around.from)) return null;

  let best: { node: Node; scope: Node } | null = null;
  tree.iterate({
    enter({ name: kind, from: start, to: end, node }) {
      if (kind !== grammar.definition || end - start !== name.length || state.sliceDoc(start, end) !== name) return;
      if (isDeclaration && start !== used.from) return;
      if (grammar.variables && !grammar.variables.has(node.parent?.name ?? "")) return;
      const scope = scopeOf(node, grammar);
      if (!scope || scope.from > from || scope.to <= from) return;
      if (start > from && grammar.unordered && !grammar.unordered.has(scope.name)) return;
      // The smallest scope counts, and in it the last one above.
      const size = best && best.scope.to - best.scope.from - (scope.to - scope.from);
      if (size === null || size > 0 || (size === 0 && start <= from)) best = { node, scope };
    },
  });
  const found = best as { node: Node; scope: Node } | null;
  // What is imported is declared in another file.
  if (!found || /^Import/.test(found.node.parent?.name ?? "")) return null;
  const lineOf = (position: number) => state.doc.lineAt(position);
  const line = lineOf(found.node.from);
  return {
    line: line.number,
    column: found.node.from - line.from + 1,
    scope: grammar.open.has(found.scope.name) ? null : { from: lineOf(found.scope.from).number, to: lineOf(found.scope.to).number },
  };
}

/** Where a variable is used that only a part of the file knows. The same name elsewhere is another variable. */
export function usagesIn(text: string, path: string, name: string, { line, column, scope }: Declared): Hit[] {
  const escaped = name.replace(/\$/g, "\\$&");
  // Behind a dot it belongs to something else, but `...name` is the variable.
  const used = new RegExp(`(?<![\\p{L}\\p{N}_$]|(?<!\\.)\\.)${escaped}(?![\\p{L}\\p{N}_$])`, "gu");
  return text.split(/\r\n?|\n/).flatMap((code, index) => {
    const number = index + 1;
    if (scope && (number < scope.from || number > scope.to)) return [];
    const found = Array.from(code.matchAll(used), (match) => match.index + 1).find((at) => number !== line || at !== column);
    return found === undefined ? [] : [{ path, line: number, column: found, text: code.trim() }];
  });
}
