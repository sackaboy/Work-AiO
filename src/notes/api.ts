import { invoke } from "@tauri-apps/api/core";

export interface Vault {
  id: number;
  name: string;
  path: string;
}

export interface FoundVault {
  id: string;
  name: string;
  path: string;
  notes: number;
  /** Why it cannot be imported. */
  problem: string | null;
}

export interface ImportedVault {
  /** The one Obsidian gave it. */
  id: string;
  name: string;
  vault: Vault | null;
  /** Links to other places, which are not copied. */
  skipped: string[];
  error: string | null;
}

export interface Entry {
  path: string;
  folder: boolean;
  /** In seconds since 1970. */
  modified: number;
}

export interface NoteInfo {
  path: string;
  tags: string[];
  aliases: string[];
  /** Files it links to, each once. */
  links: string[];
}

export interface Overview {
  /** Changes whenever a file does. */
  version: string;
  entries: Entry[];
  notes: NoteInfo[];
}

export interface NoteText {
  text: string;
  version: string;
}

export interface SearchMatch {
  line: number;
  text: string;
  from: number;
  to: number;
}

export interface SearchHit {
  path: string;
  /** Lines that match; can be more than `matches` holds. */
  count: number;
  matches: SearchMatch[];
}

export interface SearchResult {
  /** Can be more than `hits` holds. */
  total: number;
  hits: SearchHit[];
}

export interface Backlink {
  path: string;
  lines: Array<{ line: number; text: string }>;
}

export interface Moved {
  /** Notes whose links were changed. */
  updated: string[];
  /** Notes whose links should have been changed, but could not be. */
  failed: string[];
}

export interface Habits {
  daily_folder: string;
  daily_format: string;
  daily_template: string | null;
  template_folder: string;
  /** How `{{date}}` and `{{time}}` are written, when the vault says so. */
  date_format?: string | null;
  time_format?: string | null;
}

export interface AiAccess {
  enabled: boolean;
  reports: Array<{ agent: string; error: string | null }>;
}

/** Failures are strings, as Rust sends them. */
export interface NotesApi {
  listVaults(): Promise<Vault[]>;
  /** Nothing when the user cancels the choice of a folder. */
  createVault(name: string, elsewhere: boolean): Promise<Vault | null>;
  openVault(): Promise<Vault | null>;
  removeVault(id: number): Promise<void>;
  findObsidianVaults(): Promise<FoundVault[]>;
  importObsidianVaults(ids: string[]): Promise<ImportedVault[]>;

  /** Nothing when it is still what `known` stands for. */
  readVault(id: number, known: string | null): Promise<Overview | null>;
  readNote(id: number, path: string): Promise<NoteText>;
  /** Returns the new version, or nothing when the note is no longer `version`. */
  writeNote(id: number, path: string, text: string, version: string | null): Promise<string | null>;
  createNote(id: number, path: string, text: string): Promise<void>;
  createFolder(id: number, path: string): Promise<void>;
  moveEntry(id: number, from: string, to: string): Promise<Moved>;
  deleteEntry(id: number, path: string): Promise<void>;
  revealEntry(id: number, path: string): Promise<void>;
  readAttachment(id: number, path: string): Promise<ArrayBuffer>;
  search(id: number, query: string): Promise<SearchResult>;
  listBacklinks(id: number, path: string): Promise<Backlink[]>;
  readHabits(id: number): Promise<Habits>;

  getAiAccess(): Promise<boolean>;
  setAiAccess(enabled: boolean): Promise<AiAccess>;
  openUrl(url: string): Promise<void>;
}

export const tauriNotesApi: NotesApi = {
  listVaults: () => invoke("list_vaults"),
  createVault: (name, elsewhere) => invoke("create_vault", { name, elsewhere }),
  openVault: () => invoke("open_vault"),
  removeVault: (id) => invoke("remove_vault", { id }),
  findObsidianVaults: () => invoke("find_obsidian_vaults"),
  importObsidianVaults: (ids) => invoke("import_obsidian_vaults", { ids }),

  readVault: (id, known) => invoke("read_vault", { id, known }),
  readNote: (id, path) => invoke("read_note", { id, path }),
  writeNote: (id, path, text, version) => invoke("write_note", { id, path, text, version }),
  createNote: (id, path, text) => invoke("create_note", { id, path, text }),
  createFolder: (id, path) => invoke("create_note_folder", { id, path }),
  moveEntry: (id, from, to) => invoke("move_note_entry", { id, from, to }),
  deleteEntry: (id, path) => invoke("delete_note_entry", { id, path }),
  revealEntry: (id, path) => invoke("reveal_note_entry", { id, path }),
  readAttachment: (id, path) => invoke("read_note_attachment", { id, path }),
  search: (id, query) => invoke("search_notes", { id, query }),
  listBacklinks: (id, path) => invoke("list_backlinks", { id, path }),
  readHabits: (id) => invoke("read_note_habits", { id }),

  getAiAccess: () => invoke("get_ai_access"),
  setAiAccess: (enabled) => invoke("set_ai_access", { enabled }),
  openUrl: (url) => invoke("open_external_url", { url }),
};
