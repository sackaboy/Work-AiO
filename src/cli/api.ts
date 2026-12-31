import { invoke } from "@tauri-apps/api/core";

import type { Blame } from "./blame";
import { type CurlApi, tauriCurlApi } from "./curl/api";
import { type DatabaseApi, tauriDatabaseApi } from "./database/api";
import { type PluginsApi, tauriPluginsApi, terminalChannel } from "./plugins/api";

export type SpaceKind = "project" | "folder";

export interface Project {
  name: string;
  /** For display only. */
  path: string;
  branch: string | null;
  /** Kept at the top of the list. */
  pinned: boolean;
  /** Pinned projects are listed from the lowest to the highest. */
  pin_order?: number;
}

export interface Space extends Project {
  id: number;
  kind: SpaceKind;
  missing: boolean;
  /** The git repositories inside, when the space is a folder. */
  projects: Project[];
}

/** Where a terminal opens; `project` names a repository inside a folder space. */
export interface Target {
  spaceId: number;
  project: string | null;
}

/** What a tab runs: the shell or an installed coding agent. `claudeask` is Claude Code with its permission prompts. */
export type Tool = "shell" | "claude" | "claudeask" | "codex" | "gemini" | "opencode";

/** A past chat with an agent. */
export interface Chat {
  id: string;
  tool: "claude" | "codex";
  title: string;
  updated: string;
  /** Where it took place. For display only. */
  folder: string;
}

export interface Chats {
  /** Newest first. */
  chats: Chat[];
  /** Why some chats are missing from the list. */
  problem: string | null;
}

export type FileStatus ="modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

export interface ChangedFile {
  path: string;
  old_path: string | null;
  status: FileStatus;
  staged: boolean;
  unstaged: boolean;
}

export interface Changes {
  /** False when the project is not in a git repository. */
  repository: boolean;
  /** The top folder of the repository. */
  root?: string;
  branch: string | null;
  files: ChangedFile[];
  /** Can be more than `files` holds. */
  total: number;
}

export interface DiffLine {
  kind: "hunk" | "context" | "added" | "removed";
  number: number | null;
  text: string;
}

export interface FileDiff {
  binary: boolean;
  truncated: boolean;
  lines: DiffLine[];
}

/** A whole file in the last commit and on disk; null where there is no such file. */
export interface FileVersions {
  before: string | null;
  after: string | null;
}

export interface Commit {
  id: string;
  short: string;
  author: string;
  date: string;
  /** First line of the message. */
  subject: string;
  /** Address of the author's picture. */
  avatar: string | null;
  /** Without the author. */
  co_authors: Person[];
  tags: string[];
  /** No remote has it, as far as the last fetch or push tells. */
  unpushed: boolean;
}

export interface Person {
  name: string;
  avatar: string | null;
}

export interface CommitLog {
  /** Newest first. */
  commits: Commit[];
  /** There are older ones. */
  more: boolean;
}

export type CommitFile = Pick<ChangedFile, "path" | "old_path" | "status">;

export interface CommitDetails {
  message: string;
  files: CommitFile[];
  /** Can be more than `files` holds. */
  total: number;
}

export interface FileContent {
  text: string;
  /** Changes whenever the content does. */
  version: string;
}

/** A file on this computer that a text names. */
export interface FoundFile {
  /** From the top of the disk. */
  path: string;
  /** Where it is in the project; null when it is somewhere else. */
  inside: string | null;
  /** In milliseconds since 1970. */
  modified: number;
}

export interface Entry {
  name: string;
  path: string;
  folder: boolean;
}

/** A file or folder of a project. */
export interface Place extends Target {
  path: string;
}

/** What is in a new file, and the folders between it and the one it is created in, which need not be there. */
export interface NewContent {
  above: string[];
  text: string;
}

export interface Folder {
  /** Where it is itself; "" is the top one. */
  path: string;
  entries: Entry[];
  /** Can be more than `entries` holds. */
  total: number;
}

export interface Branch {
  name: string;
  /** Set when the branch is only on this remote, not on this computer yet. */
  remote: string | null;
  updated: string;
}

export interface Branches {
  repository: boolean;
  current: string | null;
  default: string | null;
  /** Newest first. */
  branches: Branch[];
  has_remote: boolean;
  /** The current branch exists on the remote. */
  published: boolean;
  ahead: number;
  behind: number;
  /** A merge stopped at conflicts. */
  merging: boolean;
  /** A rebase stopped at conflicts, or where the user wanted it to. */
  rebasing?: boolean;
  /** Files with uncommitted changes. */
  changed: number;
}

export type GitAction =
  | { type: "fetch" }
  | { type: "pull" }
  | { type: "push" }
  | { type: "switch"; name: string; remote: string | null }
  | { type: "create"; name: string }
  | { type: "merge"; name: string; remote: string | null }
  | { type: "abort_merge" }
  | { type: "continue_rebase" }
  | { type: "abort_rebase" }
  /** `paths` null means every change. */
  | { type: "commit"; paths: string[] | null; summary: string; description: string }
  | { type: "commit_all_but"; except: string[]; summary: string; description: string }
  | { type: "checkout_pull"; number: number; branch: string; fork: boolean }
  /** Puts a file back as it is in the last commit. What is on disk goes to the Trash. */
  | { type: "discard"; path: string; status: FileStatus }
  /** These add a line to `.gitignore`. A path that ends with a slash is a folder. */
  | { type: "ignore_path"; path: string }
  | { type: "ignore_extension"; extension: string };

/** Whose sign-in is used on the server. */
export type Account = "automatic" | "github_desktop" | "glab";

export interface PullRequest {
  number: number;
  title: string;
  author: string;
  branch: string;
  /** The branch is in someone's copy of the repository. */
  fork: boolean;
  draft: boolean;
  updated: string;
  url: string;
}

/** A place in a file. Lines and columns count from 1. */
export interface Hit {
  path: string;
  line: number;
  column: number;
  text: string;
}

export interface TextQuery {
  text: string;
  case_sensitive: boolean;
  words: boolean;
  regex: boolean;
  /** Such as `*.java, !*Test.java`; empty means every file. */
  files: string;
}

export interface SymbolQuery {
  name: string;
  path: string;
  line: number;
  qualifier: string | null;
}

export interface SymbolResult {
  /** The most likely one first. */
  definitions: Hit[];
  /** The first definition is meant, as far as the code tells. */
  certain: boolean;
  implementations: Hit[];
  usages: Hit[];
  /** Can be more than `usages` holds. */
  total: number;
}

export interface NamedPlace {
  name: string;
  path: string;
  line: number;
}

/** An HTTP endpoint of a Spring controller. */
export interface Endpoint extends NamedPlace {
  /** `GET`, `GET,HEAD`, or `ANY`. */
  method: string;
  url: string;
  /** Declared by a Feign client: a call to another service. */
  client: boolean;
}

export interface Names {
  files: string[];
  types: NamedPlace[];
  endpoints: Endpoint[];
}

export interface Paths {
  /** Folders come first and end with a slash. */
  paths: string[];
  /** Can be more than `paths` holds. */
  total: number;
}

export interface TerminalSize {
  rows: number;
  cols: number;
}

export interface TerminalEvents {
  output(bytes: Uint8Array): void;
  exit(code: number): void;
}

/** Everything the Carson CLI window may ask of the backend. */
export interface CliApi extends DatabaseApi, CurlApi, PluginsApi {
  listSpaces(): Promise<Space[]>;
  /** Asks the user for a folder; resolves to null when they cancel. */
  addSpace(kind: SpaceKind): Promise<number | null>;
  renameSpace(id: number, name: string): Promise<void>;
  removeSpace(id: number): Promise<void>;
  pinProject(target: Target, pinned: boolean): Promise<void>;
  /** Gets the pinned projects from the first to the last. */
  reorderPins(order: Target[]): Promise<void>;

  listChanges(target: Target): Promise<Changes>;
  /** Difference between the last commit and the file on disk. */
  readDiff(target: Target, path: string, status: FileStatus): Promise<FileDiff>;
  /** `oldPath` is where a renamed file was in the last commit. */
  readVersions(target: Target, path: string, oldPath: string | null): Promise<FileVersions>;
  /** The last `limit` commits of the current branch. */
  listCommits(target: Target, limit: number): Promise<CommitLog>;
  readCommit(target: Target, id: string): Promise<CommitDetails>;
  /** What a commit changed in one of its files. */
  readCommitDiff(target: Target, id: string, path: string): Promise<FileDiff>;
  /** One of the files of a commit, whole: before the commit and after it. */
  readCommitVersions(target: Target, id: string, path: string): Promise<FileVersions>;
  /** Who wrote the lines of `text`, which is the file as it is on screen. Null when git does not know the file. */
  readBlame(target: Target, path: string, text: string): Promise<Blame | null>;
  /** Lists a folder; null is the project itself. */
  listDirectory(target: Target, path: string | null): Promise<Folder>;
  readFile(target: Target, path: string): Promise<FileContent>;
  /** Looks for files by paths as they are written in a terminal; null for each one that is not there. */
  findFiles(target: Target, paths: string[]): Promise<Array<FoundFile | null>>;
  /** Reads an image anywhere on this computer, by the path of a found file. */
  readImage(path: string): Promise<ArrayBuffer>;
  /** `text` as the file at `path` would be in a code style, which is XML of IntelliJ. Nothing is saved. */
  formatCode(target: Target, path: string, text: string, style: string): Promise<string>;
  /**
   * Resolves to the new version, or to null when the file is no longer the given version and was left alone.
   * Without a version it is overwritten.
   */
  writeFile(target: Target, path: string, text: string, version: string | null): Promise<string | null>;
  /** Copies a file or folder into a folder, where "" is the top one. Nothing is replaced. Resolves to the new path. */
  copyEntry(from: Place, to: Target, folder: string): Promise<string>;
  /** Creates a file, or a folder, in the folder `at`, where "" is the top one. Without `more` it is empty. Resolves to its path. */
  createEntry(at: Place, name: string, folder: boolean, more?: NewContent): Promise<string>;
  /** Resolves to the new path. */
  renameEntry(place: Place, name: string): Promise<string>;
  /** Moves it to the Trash. */
  deleteEntry(place: Place): Promise<void>;
  /** Opens an address in the browser. */
  openUrl(url: string): Promise<void>;
  /** Shows it in Finder. */
  revealEntry(place: Place): Promise<void>;

  searchText(target: Target, query: TextQuery): Promise<{ hits: Hit[]; more: boolean }>;
  /** Methods, functions and fields whose name contains the query. */
  searchSymbols(target: Target, query: string): Promise<NamedPlace[]>;
  listNames(target: Target): Promise<Names>;
  /** Every file and folder of the project. */
  listPaths(target: Target): Promise<Paths>;
  findSymbol(target: Target, query: SymbolQuery): Promise<SymbolResult>;

  listBranches(target: Target): Promise<Branches>;
  runGit(target: Target, action: GitAction, account: Account): Promise<void>;
  listPulls(target: Target, account: Account): Promise<PullRequest[]>;
  /** Opens a pull request, or the page to write one, in the browser. */
  openPull(target: Target, page: { url: string } | { branch: string }): Promise<void>;

  /** The shell and the agents installed on this computer. */
  listTools(): Promise<Tool[]>;
  /** Past chats of the project with Claude Code and Codex. */
  listChats(target: Target): Promise<Chats>;
  /** Chats with Claude Code that took place elsewhere on this computer, newest first. */
  listOtherChats(target: Target): Promise<Chat[]>;
  /** Copies those chats into the project. Resolves to the ids that failed, and why. */
  importChats(target: Target, ids: string[]): Promise<Array<[id: string, reason: string]>>;
  /** Moves a chat with Claude Code to the Trash. */
  deleteChat(target: Target, id: string): Promise<void>;
  /** `chat` is the id of an earlier chat to go on with. */
  openTerminal(
    target: Target,
    tool: Tool,
    size: TerminalSize,
    events: TerminalEvents,
    chat?: string,
  ): Promise<number>;
  writeTerminal(id: number, data: string): Promise<void>;
  resizeTerminal(id: number, size: TerminalSize): Promise<void>;
  /** Tells the backend how much output is on screen, so it can send more. */
  terminalDrawn(id: number, bytes: number): Promise<void>;
  /** True while the shell runs a command. */
  terminalBusy(id: number): Promise<boolean>;
  /** The id of the chat that the agent in a terminal is in, if that is known. */
  terminalChat(target: Target, tool: Tool, id: number): Promise<string | null>;
  closeTerminal(id: number): Promise<void>;
  /** Stores the image in a temporary file and resolves to its path. */
  pasteImage(bytes: Uint8Array): Promise<string>;
}

export const tauriCliApi: CliApi = {
  ...tauriDatabaseApi,
  ...tauriCurlApi,
  ...tauriPluginsApi,

  listSpaces: () => invoke("list_spaces"),
  addSpace: (kind) => invoke("add_space", { kind }),
  renameSpace: (id, name) => invoke("rename_space", { id, name }),
  removeSpace: (id) => invoke("remove_space", { id }),
  pinProject: ({ spaceId, project }, pinned) => invoke("pin_project", { spaceId, project, pinned }),
  reorderPins: (order) => invoke("reorder_pins", { order: order.map(({ spaceId, project }) => [spaceId, project]) }),

  listChanges: ({ spaceId, project }) => invoke("list_changes", { spaceId, project }),
  readDiff: ({ spaceId, project }, path, status) => invoke("read_diff", { spaceId, project, path, status }),
  readVersions: ({ spaceId, project }, path, oldPath) => invoke("read_versions", { spaceId, project, path, oldPath }),
  listCommits: ({ spaceId, project }, limit) => invoke("list_commits", { spaceId, project, limit }),
  readCommit: ({ spaceId, project }, id) => invoke("read_commit", { spaceId, project, id }),
  readCommitDiff: ({ spaceId, project }, id, path) => invoke("read_commit_diff", { spaceId, project, id, path }),
  readCommitVersions: ({ spaceId, project }, id, path) => invoke("read_commit_versions", { spaceId, project, id, path }),
  readBlame: ({ spaceId, project }, path, text) => invoke("read_blame", { spaceId, project, path, text }),
  listDirectory: ({ spaceId, project }, path) => invoke("list_directory", { spaceId, project, path }),
  readFile: ({ spaceId, project }, path) => invoke("read_file", { spaceId, project, path }),
  findFiles: ({ spaceId, project }, paths) => invoke("find_files", { spaceId, project, paths }),
  readImage: (path) => invoke("read_image", { path }),
  formatCode: ({ spaceId, project }, path, text, style) => invoke("format_code", { spaceId, project, path, text, style }),
  writeFile: ({ spaceId, project }, path, text, version) =>
    invoke("write_file", { spaceId, project, path, text, version }),
  copyEntry: ({ spaceId, project, path }, to, folder) =>
    invoke("copy_entry", { spaceId, project, path, toSpaceId: to.spaceId, toProject: to.project, folder }),
  createEntry: ({ spaceId, project, path }, name, folder, more) =>
    invoke("create_entry", { spaceId, project, path, name, folder, ...more }),
  renameEntry: ({ spaceId, project, path }, name) => invoke("rename_entry", { spaceId, project, path, name }),
  deleteEntry: ({ spaceId, project, path }) => invoke("delete_entry", { spaceId, project, path }),
  openUrl: (url) => invoke("open_external_url", { url }),
  revealEntry: ({ spaceId, project, path }) => invoke("reveal_entry", { spaceId, project, path }),

  searchText: ({ spaceId, project }, query) => invoke("search_text", { spaceId, project, query }),
  searchSymbols: ({ spaceId, project }, query) => invoke("search_symbols", { spaceId, project, query }),
  listNames: ({ spaceId, project }) => invoke("list_names", { spaceId, project }),
  listPaths: ({ spaceId, project }) => invoke("list_paths", { spaceId, project }),
  findSymbol: ({ spaceId, project }, query) => invoke("find_symbol", { spaceId, project, query }),

  listBranches: ({ spaceId, project }) => invoke("list_branches", { spaceId, project }),
  runGit: ({ spaceId, project }, action, account) => invoke("run_git", { spaceId, project, action, account }),
  listPulls: ({ spaceId, project }, account) => invoke("list_pulls", { spaceId, project, account }),
  openPull: ({ spaceId, project }, page) => invoke("open_pull", { spaceId, project, ...page }),

  listTools: () => invoke("list_tools"),
  listChats: ({ spaceId, project }) => invoke("list_chats", { spaceId, project }),
  listOtherChats: ({ spaceId, project }) => invoke("list_other_chats", { spaceId, project }),
  importChats: ({ spaceId, project }, ids) => invoke("import_chats", { spaceId, project, ids }),
  deleteChat: ({ spaceId, project }, id) => invoke("delete_chat", { spaceId, project, id }),
  openTerminal: ({ spaceId, project }, tool, { rows, cols }, events, chat) => {
    return invoke("open_terminal", { spaceId, project, tool, chat, rows, cols, onEvent: terminalChannel(events) });
  },
  writeTerminal: (id, data) => invoke("write_terminal", { id, data }),
  resizeTerminal: (id, { rows, cols }) => invoke("resize_terminal", { id, rows, cols }),
  terminalDrawn: (id, bytes) => invoke("terminal_drawn", { id, bytes }),
  terminalBusy: (id) => invoke("terminal_busy", { id }),
  terminalChat: ({ spaceId, project }, tool, id) => invoke("terminal_chat", { spaceId, project, tool, id }),
  closeTerminal: (id) => invoke("close_terminal", { id }),
  pasteImage: (bytes) => invoke("paste_image", bytes),
};
