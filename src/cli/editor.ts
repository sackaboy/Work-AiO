import { foldAll, type LanguageSupport, LanguageDescription, unfoldAll } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { type Diagnostic, forEachDiagnostic, setDiagnostics } from "@codemirror/lint";
import { Compartment, EditorState, type Extension, type Text, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";

import { errorMessage } from "../api";
import { h } from "../dom";
import type { CliApi, Target } from "./api";
import { annotate, annotates, blameView, showBlame, showsAuthors } from "./blame";
import { bookmarksOf, keepBookmarks } from "./bookmarks";
import { styleXml } from "./codeStyle";
import { isWithin } from "./files";
import { type Counted, countsView, interfacesIn, showCounts } from "./implementations";
import { indentationFor, indentWith, tabKey } from "./indentation";
import { docView, showDocs } from "./javadoc";
import { lineChanges } from "./lineChanges";
import { foldTypes, lineMarks, type MarkKind, markedLines, markLines } from "./marks";
import type { MenuItem } from "./menu";
import { codeNavigation, type SymbolAt, type SymbolGoal } from "./navigation";
import type { FoundProblem } from "./plugins/api";
import { findInFile } from "./searchPanel";
import type { TerminalPane } from "./terminal";
import { codeColors } from "./theme";

export interface FilePane extends TerminalPane {
  /** Shows what others wrote to the file, unless there are unsaved edits. */
  refresh(): Promise<void>;
  /** Shows what is on disk, also when that drops unsaved edits. */
  reload(): Promise<void>;
  /** The file has a new name or place. Unsaved edits stay. */
  move(path: string): void;
  /** Saves edits, unless another program changed the file too: that is for the user to decide. */
  autoSave(): Promise<void>;
  /** Lays the code out in the chosen style, as an edit that is not saved. */
  reformat(): Promise<void>;
  /** The code style, or what the editor shows, was changed. */
  refreshStyle(): void;
  /** There are other commits now. */
  refreshAuthors(): void;
  /** Where the cursor is. */
  position(): { line: number; column: number } | null;
  /** What can be shown or hidden in the whole file. */
  viewMenu(): MenuItem[];
  /** Puts the cursor there and scrolls to it, once the file is shown. */
  reveal(line: number, column?: number): void;
  /** What is on screen, or null when the file is not read yet. */
  text(): string | null;
  /** Plugins were turned on or off. What one that is not on any more had marked is taken away. */
  refreshPlugins(isOn: (plugin: string) => boolean): void;
  /**
   * Marks what checks found in the file as it is on disk, in place of what they found before.
   * Only when they are `complete`, finding nothing means that there is nothing. With `text` they are about that,
   * which need not be on disk.
   */
  showProblems(problems: FoundProblem[], complete: boolean, text?: Text): void;
}

/** A right click on selected code. */
export interface CodeMenu {
  /** What is selected now: `src/App.ts:3-7`, or `src/App.ts:3` for a single line. */
  reference(): string;
  /** The first line that is selected. */
  line: number;
  anchor: HTMLElement;
  point: { x: number; y: number };
  /** What the system menu would offer for the selection. */
  edit: MenuItem[];
}

/** What the margin of a file needs from the window. */
export interface MarginEvents {
  /** Whether a debugger can stop in this file. */
  canStop(path: string): boolean;
  menu(items: MenuItem[], anchor: HTMLElement, point: { x: number; y: number }): void;
  listBookmarks(): void;
}

/** `live` came from a program that is asked while the user types, and the others from a check of the saved file. */
type Marked = Diagnostic & { live?: boolean };

function diagnosticsOf(state: EditorState): Marked[] {
  const marked: Marked[] = [];
  forEachDiagnostic(state, (diagnostic, from, to) => marked.push({ ...diagnostic, from, to }));
  return marked;
}

const NO_MARGIN: MarginEvents = { canStop: () => false, menu: () => {}, listBookmarks: () => {} };

const DOCS_KEY = "carson-cli.docs";

export const look = EditorView.theme(
  {
    "&": { height: "100%", backgroundColor: "transparent", fontSize: "13px" },
    ".cm-scroller": { fontFamily: '"JetBrains Mono", Menlo, monospace', lineHeight: "1.55" },
    ".cm-gutters": { backgroundColor: "transparent", color: "#6b6f7d", border: "none" },
  },
  { dark: true },
);

const AUTO_SAVE_KEY = "carson-cli.auto-save";

/** Off until the user turns it on. */
export const autoSaves = (): boolean => localStorage.getItem(AUTO_SAVE_KEY) === "on";
export const setAutoSaves = (on: boolean): void => localStorage.setItem(AUTO_SAVE_KEY, on ? "on" : "off");

const DRAFT = "carson-cli.draft:";
const DRAFT_MS = 300;
/** Until git is asked again, when the file was edited meanwhile. */
const BLAME_MS = 1000;
/** Usages are counted again after this time, when the user comes back to the file. */
const COUNTS_KEEP_MS = 10_000;
/** This many names are looked for at the same time. */
const COUNTS_AT_ONCE = 4;

const draftKey = ({ spaceId, project }: Target, path: string): string => DRAFT + JSON.stringify([spaceId, project, path]);

/**
 * Paths of files with unsaved edits from before the app was closed. Quitting asks
 * nothing on macOS, so edits are kept as drafts. Those of removed spaces are dropped.
 */
export function keptDrafts(spaceIds: number[]): string[] {
  const paths: string[] = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(DRAFT)) continue;
    const [spaceId, , path] = JSON.parse(key.slice(DRAFT.length)) as [number, string | null, string];
    if (spaceIds.includes(spaceId)) paths.push(path);
    else localStorage.removeItem(key);
  }
  return paths;
}

/** Keeps drafts with their files when `from`, a file or a folder, becomes `to`. */
export function moveDrafts({ spaceId, project }: Target, from: string, to: string): void {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(DRAFT)) continue;
    const [space, name, path] = JSON.parse(key.slice(DRAFT.length)) as [number, string | null, string];
    if (space !== spaceId || name !== project || !isWithin(path, from)) continue;
    const draft = localStorage.getItem(key)!;
    // Removed first: both together may be more than there is room for.
    localStorage.removeItem(key);
    localStorage.setItem(draftKey({ spaceId, project }, to + path.slice(from.length)), draft);
  }
}

const countOf = (problems: number): string => (problems ? `${problems} problem${problems > 1 ? "s" : ""}` : "");

/** Windows line ends only when every line has them; otherwise nothing is converted. */
export function lineSeparatorOf(text: string): string {
  return /\r\n/.test(text) && !/(^|[^\r])\n/.test(text) ? "\r\n" : "\n";
}

/** Pasted lines end like those of the file. */
const withLineEnds = (pasted: string, { lineBreak }: EditorState): string => pasted.replace(/\r\n?|\n/g, lineBreak);

/** The one change that makes `before` into `after`, as small as it can be. */
export function difference(before: Text, after: Text): { from: number; to: number; insert: Text } {
  const [from, to] = [before.toString(), after.toString()];
  const shorter = Math.min(from.length, to.length);
  let start = 0;
  while (start < shorter && from[start] === to[start]) start += 1;
  let end = 0;
  while (end < shorter - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end += 1;
  return { from: start, to: from.length - end, insert: after.slice(start, to.length - end) };
}

/** The place in `after` behind as much code as there is before `position`, when only its layout is different. */
export function samePlace(before: string, position: number, after: string): number {
  let left = before.slice(0, position).replace(/\s/g, "").length;
  let place = 0;
  for (; left > 0 && place < after.length; place += 1) if (/\S/.test(after[place])) left -= 1;
  // At the start of a word it stays there.
  if (/\s/.test(before.charAt(position - 1))) while (/\s/.test(after.charAt(place))) place += 1;
  return place;
}

/** Where the selected code is. A selection that ends at the start of a line does not include that line. */
export function selectedLines({ doc, selection }: EditorState, path: string): string {
  const { from, to } = selection.main;
  const first = doc.lineAt(from).number;
  const end = doc.lineAt(to);
  const last = to === end.from && end.number > first ? end.number - 1 : end.number;
  return `${path}:${first}${last > first ? `-${last}` : ""}`;
}

/** A tab with a whole file, to read and to edit. */
export function createFilePane(
  api: CliApi,
  target: Target,
  path: string,
  onTitle: (title: string) => void,
  onSaved: () => void,
  onSymbol: (goal: SymbolGoal, symbol: SymbolAt) => void = () => {},
  /** Returns false to leave it to the system menu. */
  onCodeMenu: (menu: CodeMenu) => boolean = () => false,
  /** What plugins add. The path can change later. */
  extras: (path: () => string) => Extension = () => [],
  /** For code that is not a file of the project. */
  readOnly = false,
  margin: MarginEvents = NO_MARGIN,
): FilePane {
  let name = path.slice(path.lastIndexOf("/") + 1);
  const status = h("span", { class: "editor-status", testid: "editor-status" });
  const saveButton = h("button", {
    type: "button",
    class: "button small",
    testid: "editor-save",
    title: "Save (⌘S)",
    text: "Save",
    hidden: readOnly,
    on: { click: () => void save() },
  });
  // The code of a library is only read, so its comments are easy to read from the start.
  let rendersDocs = readOnly || localStorage.getItem(DOCS_KEY) === "on";
  const docsButton = h("button", {
    type: "button",
    class: "button small docs-toggle",
    testid: "editor-docs",
    title: "Show doc comments as they are meant to be read (⌃⌥Q)",
    text: "Docs",
    on: { click: () => turnDocs() },
  });
  const conflict = h(
    "div",
    { class: "notice editor-conflict", role: "alert", testid: "editor-conflict", hidden: true },
    h("span", { text: "This file was changed by another program since you opened it." }),
    h("button", {
      type: "button",
      class: "button small",
      testid: "editor-reload",
      text: "Discard my edits",
      on: { click: () => void load(true) },
    }),
    h("button", {
      type: "button",
      class: "button small",
      testid: "editor-overwrite",
      text: "Overwrite the file",
      on: { click: () => void save(true) },
    }),
  );
  const place = h("span", { class: "editor-path", text: path });
  const body = h("div", { class: "editor-body" });
  const element = h(
    "div",
    { class: "editor-pane", testid: "editor" },
    h("div", { class: "editor-bar" }, place, status, docsButton, saveButton),
    conflict,
    body,
  );

  const language = new Compartment();
  const plugins = new Compartment();
  const indentation = new Compartment();
  let support: LanguageSupport | null = null;
  let indenting: Extension = [];
  let view: EditorView | null = null;
  let version = "";
  /** The text on disk, as far as we know. */
  let saved: Text | null = null;
  let error: string | null = null;
  let saving = false;
  let formatting = false;
  /** What the last check came to, until the file is edited. */
  let checked = "";
  let disposed = false;
  let key = draftKey(target, path);
  let draftTimer = 0;
  let pending: { line: number; column: number } | null = null;
  /** The text whose authors were asked for last. */
  let blamed: Text | null = null;
  /** When usages were counted last. */
  let countedAt = 0;
  /** The lines that are kept, by what they are marked with. */
  const kept: Record<MarkKind, string> = { breakpoint: "", bookmark: "" };
  /** Whether a debugger could stop in this file when the breakpoints were read. */
  let stops = false;

  const isDirty = (): boolean => view !== null && saved !== null && !view.state.doc.eq(saved);

  function update(): void {
    const dirty = isDirty();
    onTitle(dirty ? `${name} ●` : name);
    status.textContent = error ?? (saving ? "Saving…" : formatting ? "Reformatting…" : dirty ? "Unsaved" : checked);
    status.classList.toggle("error", error !== null);
    saveButton.disabled = !dirty || saving;
    docsButton.hidden = !hasDocs();
    docsButton.setAttribute("aria-pressed", String(rendersDocs));
  }

  const hasDocs = (): boolean => name.endsWith(".java");

  function turnDocs(): void {
    rendersDocs = !rendersDocs;
    if (!readOnly) localStorage.setItem(DOCS_KEY, rendersDocs ? "on" : "off");
    if (view) showDocs(view, rendersDocs);
    update();
  }

  /** Asks git who wrote what is on screen. Only `annotating` needs to know why that did not work. */
  async function loadBlame(annotating = false): Promise<void> {
    if (!view || readOnly) return;
    if (!annotating && !showsAuthors() && !annotates(view.state)) return showBlame(view, null);
    const { doc } = view.state;
    blamed = doc;
    try {
      const blame = await api.readBlame(target, path, view.state.sliceDoc());
      if (disposed || blamed !== doc) return;
      // Edits move the names along, but not those that come too late.
      if (view.state.doc !== doc) return void window.setTimeout(() => void loadBlame(annotating), BLAME_MS);
      showBlame(view, blame);
      if (!annotating) return;
      if (!blame) throw "Git does not know this file yet, so there is nobody to show.";
      annotate(view, true);
    } catch (thrown) {
      if (!annotating || disposed) return;
      error = errorMessage(thrown);
      update();
    }
  }

  /** Counts where the interfaces on screen are used and implemented. */
  async function loadCounts(): Promise<void> {
    if (!view || readOnly) return;
    countedAt = Date.now();
    const { state } = view;
    const wanted = interfacesIn(state);
    // Methods with the same name have the same counts.
    const names = [...new Map(wanted.map((item) => [item.name, item])).values()];
    const counts = new Map<string, Omit<Counted, "line">>();
    const countNext = async (): Promise<void> => {
      for (let next = names.shift(); next && !disposed; next = names.shift()) {
        const { name, line } = next;
        const result = await api.findSymbol(target, { name, path, line, qualifier: null }).catch(() => null);
        if (result) counts.set(name, { name, usages: result.total, implementations: result.implementations.length });
      }
    };
    await Promise.all(Array.from({ length: COUNTS_AT_ONCE }, countNext));
    // After an edit the lines are not right any more. They are counted again once it is saved.
    if (disposed || view.state.doc !== state.doc) return;
    showCounts(view, wanted.flatMap(({ name, line }) => (counts.has(name) ? { ...counts.get(name)!, line } : [])), onSymbol);
  }

  function toggleBlame(): void {
    if (!view) return;
    error = null;
    update();
    if (annotates(view.state)) annotate(view, false);
    else void loadBlame(true);
  }

  async function loadMarks(): Promise<void> {
    if (!view || readOnly) return;
    markLines(view, "bookmark", bookmarksOf(target).filter((item) => item.path === path).map(({ line }) => line));
    kept.bookmark = markedLines(view.state, "bookmark").join();
    await loadBreakpoints();
  }

  /** Reads them once: after that, what is on screen moves with the edits and is newer. */
  async function loadBreakpoints(): Promise<void> {
    if (!view || readOnly || stops === margin.canStop(path)) return;
    stops = margin.canStop(path);
    const lines = stops ? await api.readBreakpoints(target, path).catch(() => []) : [];
    if (disposed) return;
    markLines(view, "breakpoint", lines);
    kept.breakpoint = markedLines(view.state, "breakpoint").join();
  }

  /** Keeps the marks at the lines where they are now. */
  function keepMarks(): void {
    if (!view || readOnly) return;
    const { state } = view;
    const lines = markedLines(state, "bookmark");
    if (lines.join() !== kept.bookmark) {
      kept.bookmark = lines.join();
      keepBookmarks(target, path, lines.map((line) => ({ line, text: state.doc.line(line).text.trim().slice(0, 200) })));
    }
    const stops = markedLines(state, "breakpoint");
    // Without the plugin they are not shown, but they stay.
    if (stops.join() === kept.breakpoint || !margin.canStop(path)) return;
    kept.breakpoint = stops.join();
    api.setBreakpoints(target, path, stops).catch((thrown) => {
      error = errorMessage(thrown);
      update();
    });
  }

  function toggleMark(kind: MarkKind, line: number): void {
    if (!view || readOnly) return;
    const lines = markedLines(view.state, kind);
    markLines(view, kind, lines.includes(line) ? lines.filter((other) => other !== line) : [...lines, line]);
    keepMarks();
  }

  const viewMenu = (): MenuItem[] => {
    if (!view) return [];
    const editor = view;
    return [
      ...(readOnly ? [] : [{ label: annotates(editor.state) ? "Close annotations" : "Annotate with Git Blame", testid: "annotate", run: toggleBlame }]),
      ...(hasDocs() ? [{ label: rendersDocs ? "Show doc comments as written" : "Show doc comments rendered", testid: "render-docs", run: turnDocs }] : []),
      { label: "Collapse all", testid: "fold-all", run: () => void foldAll(editor) },
      { label: "Expand all", testid: "unfold-all", run: () => void unfoldAll(editor) },
    ];
  };

  /** A right click in the margin, also on the numbers. */
  function marginMenu(event: MouseEvent): void {
    if (!view || !(event.target as Element).closest(".cm-gutters")) return;
    event.preventDefault();
    const line = view.state.doc.lineAt(view.lineBlockAtHeight(event.clientY - view.documentTop).from).number;
    const mark = (kind: MarkKind, label: string): MenuItem => ({
      label: `${markedLines(view!.state, kind).includes(line) ? "Remove" : "Set"} ${label}`,
      testid: `toggle-${kind}`,
      run: () => toggleMark(kind, line),
    });
    margin.menu(
      [
        ...(margin.canStop(path) && !readOnly ? [mark("breakpoint", "breakpoint (⌘F8)")] : []),
        ...(readOnly ? [] : [mark("bookmark", "bookmark (F3)")]),
        { label: "Show bookmarks (⌘F3)", testid: "show-bookmarks", run: margin.listBookmarks },
        ...viewMenu(),
      ],
      view.contentDOM,
      { x: event.clientX, y: event.clientY },
    );
  }
  body.addEventListener("contextmenu", marginMenu);

  function keepDraft(): void {
    window.clearTimeout(draftTimer);
    try {
      if (view && isDirty()) localStorage.setItem(key, JSON.stringify({ version, text: view.state.sliceDoc() }));
      else localStorage.removeItem(key);
    } catch {
      // Too large to keep; saving still works.
    }
  }

  /** Puts back edits from before the app was closed, as edits that are not saved. */
  function restoreDraft(editor: EditorView): void {
    const stored = localStorage.getItem(key);
    if (stored === null) return;
    const draft = JSON.parse(stored) as { version: string; text: string };
    replaceText(editor, draft.text);
    // Of the file that was edited, so that saving notices when it has changed since.
    if (isDirty()) version = draft.version;
  }

  function codeMenu(event: MouseEvent, editor: EditorView): boolean {
    const { from, to } = editor.state.selection.main;
    const position = editor.posAtCoords({ x: event.clientX, y: event.clientY }, false);
    if (from === to || position < from || position > to) return false;
    // Read when an item is chosen: an agent may change the file while the menu is open.
    const selected = (): string =>
      editor.state.selection.ranges
        .filter((range) => !range.empty)
        .map((range) => editor.state.sliceDoc(range.from, range.to))
        .join(editor.state.lineBreak);
    const item = (label: string, testid: string, action: () => Promise<void>): MenuItem => ({
      label,
      testid,
      run() {
        editor.focus();
        action().catch((thrown) => {
          error = errorMessage(thrown);
          update();
        });
      },
    });
    const shown = onCodeMenu({
      reference: () => selectedLines(editor.state, path),
      line: editor.state.doc.lineAt(from).number,
      anchor: editor.contentDOM,
      point: { x: event.clientX, y: event.clientY },
      edit: [
        item("Cut", "code-cut", async () => {
          const text = selected();
          if (!text) return;
          await navigator.clipboard.writeText(text);
          // Only what is on the clipboard now may go.
          if (selected() === text) editor.dispatch(editor.state.replaceSelection(""), { userEvent: "delete.cut" });
        }),
        item("Copy", "code-copy", async () => {
          const text = selected();
          if (text) await navigator.clipboard.writeText(text);
        }),
        item("Paste", "code-paste", async () => {
          const text = await navigator.clipboard.readText();
          if (text) editor.dispatch(editor.state.replaceSelection(withLineEnds(text, editor.state)), { userEvent: "input.paste" });
        }),
      ],
    });
    if (shown) event.preventDefault();
    return shown;
  }

  function newState(text: string): EditorState {
    return EditorState.create({
      doc: text,
      extensions: [
        EditorState.lineSeparator.of(lineSeparatorOf(text)),
        EditorState.readOnly.of(readOnly),
        EditorView.clipboardInputFilter.of(withLineEnds),
        keymap.of([
          { key: "Mod-s", scope: "editor search-panel", preventDefault: true, run: () => (void save(), true) },
          { key: "Mod-Alt-l", preventDefault: true, run: () => (void reformat(), true) },
        ]),
        codeNavigation(onSymbol),
        blameView,
        lineMarks({
          canStop: () => !readOnly && margin.canStop(path),
          toggle: toggleMark,
          listBookmarks: margin.listBookmarks,
        }),
        foldTypes,
        hasDocs() ? docView(rendersDocs, (url) => void api.openUrl(url).catch(() => {})) : [],
        findInFile(),
        plugins.of(extras(() => path)),
        EditorView.domEventHandlers({ contextmenu: codeMenu }),
        basicSetup,
        // Between the numbers and the code.
        countsView(onSymbol),
        tabKey,
        indentation.of(indenting),
        look,
        codeColors,
        language.of(support ?? []),
        EditorView.updateListener.of((change) => {
          if (!change.docChanged) return;
          checked = "";
          update();
          window.clearTimeout(draftTimer);
          draftTimer = window.setTimeout(keepDraft, DRAFT_MS);
        }),
      ],
    });
  }

  /** Replaces only what is different, so the cursor and the scroll position stay. */
  function replaceText(editor: EditorView, text: string): void {
    if (lineSeparatorOf(text) !== editor.state.lineBreak) {
      const marks = (["breakpoint", "bookmark"] as const).map((kind) => [kind, markedLines(editor.state, kind)] as const);
      const isAnnotated = annotates(editor.state);
      editor.setState(newState(text));
      // They are not in the new state, and would be taken for removed.
      for (const [kind, lines] of marks) markLines(editor, kind, lines);
      annotate(editor, isAnnotated);
      return;
    }
    const next = editor.state.toText(text);
    editor.dispatch({ changes: lineChanges(editor.state.doc, next), annotations: Transaction.addToHistory.of(false) });
  }

  function reveal(): void {
    if (!view || !pending) return;
    const { doc } = view.state;
    const line = doc.line(Math.max(1, Math.min(doc.lines, pending.line)));
    const position = Math.min(line.to, line.from + pending.column - 1);
    pending = null;
    view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: "center" }) });
    view.focus();
  }

  /** Reads the file. Unsaved edits are dropped only when the user asked for that. */
  async function load(discard = false): Promise<void> {
    const known = version;
    try {
      const file = await api.readFile(target, path);
      if (disposed || saving || known !== version || (isDirty() && !discard)) return;
      error = null;
      if (file.version !== version || discard) {
        version = file.version;
        const first = view === null;
        if (!view) view = new EditorView({ state: newState(file.text), parent: body });
        else replaceText(view, file.text);
        saved = view.state.doc;
        conflict.hidden = true;
        if (first) restoreDraft(view);
        keepDraft();
        if (first) await loadMarks();
        else {
          keepMarks();
          void loadCounts();
        }
        void loadBlame();
      }
    } catch (thrown) {
      error = errorMessage(thrown);
    }
    update();
  }

  async function save(overwrite = false): Promise<void> {
    if (!view || saving || (!isDirty() && !overwrite)) return;
    const doc = view.state.doc;
    saving = true;
    error = null;
    update();
    try {
      const next = await api.writeFile(target, path, view.state.sliceDoc(), overwrite ? null : version);
      conflict.hidden = next !== null;
      if (next !== null) {
        version = next;
        saved = doc;
        keepDraft();
        keepMarks();
        void loadBlame();
        void loadCounts();
        onSaved();
      }
    } catch (thrown) {
      error = errorMessage(thrown);
    }
    saving = false;
    update();
  }

  async function reformat(): Promise<void> {
    if (!view || readOnly || formatting) return;
    const { state } = view;
    formatting = true;
    error = null;
    update();
    try {
      const formatted = await api.formatCode(target, path, state.sliceDoc(), styleXml());
      if (disposed) return;
      if (!view.state.doc.eq(state.doc)) throw "The code was edited while it was reformatted, so it stays as it is.";
      const next = state.toText(withLineEnds(formatted, state));
      if (next.eq(state.doc)) checked = "Nothing to reformat";
      else {
        const anchor = samePlace(state.doc.toString(), view.state.selection.main.head, next.toString());
        view.dispatch({ changes: lineChanges(state.doc, next), selection: { anchor }, scrollIntoView: true, userEvent: "input.format" });
      }
    } catch (thrown) {
      error = errorMessage(thrown);
    } finally {
      formatting = false;
    }
    update();
  }

  async function loadLanguage(): Promise<void> {
    support = (await LanguageDescription.matchFilename(languages, name)?.load()) ?? null;
    view?.dispatch({ effects: language.reconfigure(support ?? []) });
    void loadCounts();
  }

  async function loadIndentation(): Promise<void> {
    if (!view || readOnly) return;
    const wanted = path;
    const found = await indentationFor(api, target, wanted, view.state.sliceDoc());
    // It was renamed again, or closed.
    if (wanted !== path || disposed) return;
    indenting = indentWith(found);
    view.dispatch({ effects: indentation.reconfigure(indenting) });
  }

  return {
    element,
    async start() {
      update();
      await load();
      view?.focus();
      reveal();
      // Without colours the file can still be edited.
      await Promise.all([loadLanguage().catch(() => {}), loadIndentation()]);
    },
    focus() {
      view?.focus();
      // Meanwhile other files may have changed.
      if (Date.now() - countedAt > COUNTS_KEEP_MS) void loadCounts();
    },
    isBusy: async () => isDirty(),
    state: () => "idle",
    reveal(line, column = 1) {
      pending = { line, column };
      reveal();
    },
    text: () => view?.state.sliceDoc() ?? null,
    position() {
      if (!view) return null;
      const { head } = view.state.selection.main;
      const line = view.state.doc.lineAt(head);
      return { line: line.number, column: head - line.from + 1 };
    },
    viewMenu,
    refreshAuthors: () => void loadBlame(),
    showProblems(problems, complete, text) {
      // The lines would not be right any more.
      if (!view || (text ? view.state.doc !== text : isDirty())) return;
      const { doc } = view.state;
      const live = text !== undefined;
      // Those that were found in the other way are still true.
      const others = diagnosticsOf(view.state).filter((diagnostic) => (diagnostic.live ?? false) !== live);
      const diagnostics = problems.map(({ line: number, column, severity, message, plugin }) => {
        const line = doc.line(Math.max(1, Math.min(doc.lines, number)));
        const from = Math.min(line.to, line.from + (column || 1) - 1);
        // Without a column the whole line is meant, else the word that is there.
        const word = column ? view!.state.wordAt(from) : null;
        return { from, to: Math.max(from, word?.to ?? line.to), severity, message, source: plugin, live };
      });
      const all: Marked[] = [...others, ...diagnostics];
      view.dispatch(setDiagnostics(view.state, all));
      checked = countOf(all.length) || (complete ? "No problems" : "");
      update();
    },
    refreshPlugins(isOn) {
      if (!view) return;
      view.dispatch({ effects: plugins.reconfigure(extras(() => path)) });
      void loadBreakpoints();
      const marked = diagnosticsOf(view.state);
      const kept = marked.filter(({ source }) => source !== undefined && isOn(source));
      if (kept.length === marked.length) return;
      view.dispatch(setDiagnostics(view.state, kept));
      checked = countOf(kept.length);
      update();
    },
    async refresh() {
      if (!isDirty()) await load();
    },
    reload: () => load(true),
    async autoSave() {
      if (conflict.hidden) await save();
    },
    reformat,
    refreshStyle() {
      void loadIndentation();
      void loadBlame();
    },
    move(next) {
      path = next;
      name = path.slice(path.lastIndexOf("/") + 1);
      key = draftKey(target, path);
      place.textContent = path;
      error = null;
      update();
      void loadLanguage().catch(() => {});
      void loadIndentation();
    },
    dispose() {
      disposed = true;
      window.clearTimeout(draftTimer);
      // Closing a tab with edits asks first, so they are not wanted any more.
      // A file that could not be read never showed its draft, so nobody was asked.
      if (view) localStorage.removeItem(key);
      view?.destroy();
      element.remove();
    },
  };
}
