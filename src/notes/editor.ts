import { autocompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { indentWithTab } from "@codemirror/commands";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { Compartment, EditorSelection, EditorState, type Extension, Text, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { minimalSetup } from "codemirror";

import { errorMessage } from "../api";
import { difference, lineSeparatorOf } from "../cli/editor";
import { findInFile } from "../cli/searchPanel";
import { h } from "../dom";
import type { NotesApi } from "./api";
import { completeNotes, type Suggestions } from "./complete";
import { sectionOf, titleOf } from "./links";
import { linksChanged, livePreview } from "./livePreview";
import { type Links, renderNote } from "./reading";
import { noteHighlighting, noteLanguage } from "./syntax";

export type Mode = "live" | "reading" | "source";
export const MODES: Record<Mode, string> = { live: "Live Preview", reading: "Reading", source: "Source" };

const SAVE_MS = 400;
const DRAFT = "carson-notes.draft:";
const lines = (text: string): string[] => text.split(/\r\n?|\n/);

/** What was typed last in a note and is not saved yet. */
export function draftOf(vault: number, path: string): string | null {
  const kept = localStorage.getItem(`${DRAFT}${vault}:${path}`);
  return kept && (JSON.parse(kept) as { text: string }).text;
}

/** Of a note, or of all notes in a folder. */
export function forgetDrafts(vault: number, path: string): void {
  const start = `${DRAFT}${vault}:${path}`;
  for (const key of Object.keys(localStorage)) if (key === start || key.startsWith(`${start}/`)) localStorage.removeItem(key);
}

export interface NotePane {
  element: HTMLElement;
  path(): string;
  mode(): Mode;
  setMode(mode: Mode): void;
  /** What is in the editor now. */
  text(): string;
  start(): Promise<void>;
  focus(): void;
  /** Writes what was typed. False when it could not be: then the text is only here. */
  flush(): Promise<boolean>;
  /** Shows what others wrote, unless something was typed since. */
  refresh(): Promise<void>;
  /** Files came or went, so links may lead elsewhere. */
  relink(): void;
  move(path: string): void;
  /** Goes to a line, or to a heading or a block of the note. */
  reveal(place: number | string): void;
  insert(text: string): void;
  dispose(): void;
}

export interface PaneOptions {
  api: NotesApi;
  vault: number;
  path: string;
  mode: Mode;
  links: Links;
  suggestions: Suggestions;
  onMode(mode: Mode): void;
  /** The text changed, here or on disk. */
  onText(): void;
  onSaved(): void;
}

const look = EditorView.theme(
  {
    "&": { height: "100%", backgroundColor: "transparent", fontSize: "15px" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.65" },
    ".cm-content": { caretColor: "var(--accent)", padding: "8px 0 40vh" },
    ".cm-cursor": { borderLeftColor: "var(--accent)" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "#3a4a6b" },
  },
  { dark: true },
);

/** Puts `sign` around each selection, or takes it away. */
function wrap(sign: string) {
  return (view: EditorView): boolean => {
    const { state } = view;
    view.dispatch(
      state.changeByRange((range) => {
        const { from, to } = range;
        const around = state.sliceDoc(from - sign.length, from) === sign && state.sliceDoc(to, to + sign.length) === sign;
        // `*` inside of `**` belongs to the bold text.
        const doubled = sign.length === 1 && state.sliceDoc(from - 2, from) === sign + sign && state.sliceDoc(from - 3, from) !== sign.repeat(3);
        return around && !doubled
          ? {
              changes: [{ from: from - sign.length, to: from }, { from: to, to: to + sign.length }],
              range: EditorSelection.range(from - sign.length, to - sign.length),
            }
          : {
              changes: [{ from, insert: sign }, { from: to, insert: sign }],
              range: EditorSelection.range(from + sign.length, to + sign.length),
            };
      }),
      { userEvent: "input", scrollIntoView: true },
    );
    return true;
  };
}

/** A tab with one note. What is typed is saved by itself. */
export function createNotePane(options: PaneOptions): NotePane {
  const { api, vault, links } = options;
  let { path, mode } = options;
  const place = h("span", { class: "editor-path", testid: "note-path" });
  const status = h("span", { class: "editor-status", testid: "note-status", role: "status" });
  const modes = h(
    "div",
    { class: "note-modes", role: "group", "aria-label": "How to show the note" },
    ...(Object.keys(MODES) as Mode[]).map((value) =>
      h("button", {
        type: "button",
        class: "finder-option",
        testid: `mode-${value}`,
        data: { mode: value },
        text: MODES[value],
        on: { click: () => setMode(value) },
      }),
    ),
  );
  const conflict = h(
    "div",
    { class: "notice editor-conflict", role: "alert", testid: "note-conflict", hidden: true },
    h("span", { text: "Another program, such as Obsidian or an agent, changed or removed this note while you were typing." }),
    h("button", { type: "button", class: "button small", testid: "keep-mine", text: "Keep mine", on: { click: () => void save(true) } }),
    h("button", { type: "button", class: "button small", testid: "take-theirs", text: "Take theirs", on: { click: () => void load(true) } }),
  );
  const editing = h("div", { class: "note-editing" });
  const reading = h("div", { class: "note-reading", testid: "note-reading", tabindex: "-1", hidden: true });
  const element = h(
    "section",
    { class: "editor-pane note-pane", testid: "note-pane" },
    h("div", { class: "editor-bar" }, place, status, modes),
    conflict,
    h("div", { class: "editor-body" }, editing, reading),
  );

  let view: EditorView | null = null;
  let version: string | null = null;
  let saved: Text | null = null;
  let saving: Promise<boolean> | null = null;
  let error: string | null = null;
  let timer = 0;
  let disposed = false;
  let pending: number | string | null = null;
  const live = new Compartment();
  const draftKey = (): string => `${DRAFT}${vault}:${path}`;

  const isDirty = (): boolean => view !== null && saved !== null && !view.state.doc.eq(saved);
  /** Quitting asks nothing on macOS, so what is not saved yet is kept here as well. */
  function keepDraft(): void {
    if (!view) return;
    if (!isDirty()) {
      localStorage.removeItem(draftKey());
      return;
    }
    try {
      localStorage.setItem(draftKey(), JSON.stringify({ version, text: view.state.sliceDoc() }));
    } catch {
      // No room for it; the note itself is saved in a moment.
    }
  }

  /** With the version it was typed on, so that a newer note is not overwritten. */
  function restoreDraft(): void {
    const kept = localStorage.getItem(draftKey());
    if (!kept || !view) return;
    const draft = JSON.parse(kept) as { version: string; text: string };
    const text = Text.of(lines(draft.text));
    if (text.eq(view.state.doc)) {
      localStorage.removeItem(draftKey());
      return;
    }
    version = draft.version;
    view.dispatch({ changes: difference(view.state.doc, text) });
  }

  const liveExtension = (): Extension =>
    mode === "live" ? livePreview({ links, source: () => path, toggleTask }) : EditorView.editorAttributes.of({ class: "source" });

  function update(): void {
    place.textContent = path.replace(/\.md$/i, "").split("/").join(" / ");
    place.title = path;
    status.textContent = error ?? "";
    status.classList.toggle("error", error !== null);
    for (const button of modes.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    editing.hidden = mode === "reading";
    reading.hidden = mode !== "reading";
  }

  function draw(): void {
    if (mode !== "reading" || !view) return;
    const top = reading.scrollTop;
    reading.replaceChildren(
      h("h1", { class: "note-title", text: titleOf(path) }),
      renderNote(links, path, view.state.doc.toString(), { toggleTask: (line) => toggleTask(line + 1) }),
    );
    reading.scrollTop = top;
  }

  function toggleTask(number: number): void {
    if (!view || number > view.state.doc.lines) return;
    const line = view.state.doc.line(number);
    const found = /^([\s>]*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]/.exec(line.text);
    if (!found) return;
    const at = line.from + found[1].length;
    view.dispatch({ changes: { from: at, to: at + 1, insert: found[2] === " " ? "x" : " " }, userEvent: "input" });
    draw();
  }

  function newState(text: string): EditorState {
    return EditorState.create({
      doc: text,
      extensions: [
        EditorState.lineSeparator.of(lineSeparatorOf(text)),
        keymap.of([
          { key: "Mod-s", preventDefault: true, run: () => (void save(), true) },
          { key: "Mod-b", preventDefault: true, run: wrap("**") },
          { key: "Mod-i", preventDefault: true, run: wrap("*") },
        ]),
        findInFile(),
        minimalSetup,
        closeBrackets(),
        autocompletion({ icons: false }),
        markdownLanguage.data.of({ autocomplete: completeNotes(options.suggestions, () => path) }),
        keymap.of([...closeBracketsKeymap, indentWithTab]),
        noteLanguage(),
        noteHighlighting,
        EditorView.lineWrapping,
        // Pasted lines end like those of the note.
        EditorView.clipboardInputFilter.of((pasted, state) => lines(pasted).join(state.lineBreak)),
        EditorView.contentAttributes.of({ spellcheck: "true", autocapitalize: "off", "aria-label": "Note" }),
        look,
        live.of(liveExtension()),
        EditorView.updateListener.of((change) => {
          if (!change.docChanged) return;
          options.onText();
          // While a note is shown for the first time, a draft of it may still be waiting.
          if (saved !== null) keepDraft();
          if (!isDirty()) return;
          window.clearTimeout(timer);
          timer = window.setTimeout(() => void save(), SAVE_MS);
        }),
      ],
    });
  }

  function show(text: string): void {
    if (!view) view = new EditorView({ state: newState(text), parent: editing });
    else if (lineSeparatorOf(text) !== view.state.lineBreak) view.setState(newState(text));
    else {
      const next = view.state.toText(text);
      // Taken as saved first, or the change would be written back.
      saved = next;
      view.dispatch({ changes: difference(view.state.doc, next), annotations: Transaction.addToHistory.of(false) });
    }
    saved = view.state.doc;
  }

  async function load(discard = false): Promise<void> {
    const known = version;
    try {
      const note = await api.readNote(vault, path);
      if (disposed || saving || known !== version || (isDirty() && !discard)) return;
      error = null;
      if (note.version !== version || discard) {
        const first = view === null;
        show(note.text);
        version = note.version;
        conflict.hidden = true;
        if (first) restoreDraft();
        else keepDraft();
        draw();
        options.onText();
      }
    } catch (thrown) {
      if (!disposed) error = errorMessage(thrown);
    }
    update();
    reveal();
  }

  async function write(overwrite: boolean): Promise<boolean> {
    const doc = view!.state.doc;
    const text = view!.state.sliceDoc();
    try {
      const next = await api.writeNote(vault, path, text, overwrite ? null : version).catch(async (thrown) => {
        if (!errorMessage(thrown).includes("no longer exists")) throw thrown;
        // Somebody moved or deleted it. The user chooses, as when it was changed.
        if (!overwrite) return null;
        await api.createNote(vault, path, text);
        return (await api.readNote(vault, path)).version;
      });
      conflict.hidden = next !== null;
      if (next === null) return false;
      error = null;
      version = next;
      saved = doc;
      keepDraft();
      options.onSaved();
      return true;
    } catch (thrown) {
      error = `Not saved: ${errorMessage(thrown)}`;
      return false;
    }
  }

  async function save(overwrite = false): Promise<boolean> {
    window.clearTimeout(timer);
    // Several may wait here; each has to see what the one before it did.
    while (saving) await saving;
    if (disposed || !view || (!isDirty() && !overwrite)) return true;
    // Until the user has chosen, it would only fail again.
    if (!conflict.hidden && !overwrite) return false;
    saving = write(overwrite);
    const done = await saving;
    saving = null;
    update();
    // More was typed meanwhile.
    return done && isDirty() ? save() : done;
  }

  function reveal(): void {
    if (pending === null || !view) return;
    const line = typeof pending === "number" ? pending : sectionOf(view.state.doc.toString(), pending)?.from;
    pending = null;
    if (line === undefined) return;
    const { doc } = view.state;
    const position = doc.line(Math.max(1, Math.min(doc.lines, line))).from;
    view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: "start", yMargin: 40 }) });
    if (mode !== "reading") return;
    const note = reading.querySelector(":scope > .note-text");
    // Notes that are shown in this one number their own lines.
    const places = [...(note?.querySelectorAll<HTMLElement>("[data-line]") ?? [])].filter((item) => item.closest(".note-text") === note);
    places.filter((item) => Number(item.dataset.line) < line).pop()?.scrollIntoView({ block: "start" });
  }

  function setMode(next: Mode): void {
    if (next === mode) return;
    mode = next;
    view?.dispatch({ effects: live.reconfigure(liveExtension()) });
    update();
    draw();
    options.onMode(mode);
    focus();
  }

  function focus(): void {
    if (mode === "reading") reading.focus({ preventScroll: true });
    else view?.focus();
  }

  update();
  return {
    element,
    path: () => path,
    mode: () => mode,
    setMode,
    text: () => view?.state.doc.toString() ?? "",
    start: () => load(),
    focus,
    flush: () => save(),
    async refresh() {
      if (!isDirty()) await load();
    },
    relink() {
      view?.dispatch({ effects: linksChanged.of(null) });
      draw();
    },
    move(next) {
      // A note that was never shown has its draft only here.
      const kept = localStorage.getItem(draftKey());
      localStorage.removeItem(draftKey());
      path = next;
      if (kept) localStorage.setItem(draftKey(), kept);
      keepDraft();
      error = null;
      update();
      draw();
    },
    reveal(target) {
      pending = target;
      reveal();
    },
    insert(text) {
      if (!view) return;
      if (mode === "reading") setMode("live");
      view.dispatch(view.state.replaceSelection(Text.of(lines(text))), { userEvent: "input", scrollIntoView: true });
      view.focus();
    },
    dispose() {
      disposed = true;
      window.clearTimeout(timer);
      // Closing with something that is not saved asks first. One that was never shown keeps it.
      if (view) localStorage.removeItem(draftKey());
      view?.destroy();
      element.remove();
    },
  };
}
