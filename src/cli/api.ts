import { Channel, invoke } from "@tauri-apps/api/core";

export type SpaceKind = "project" | "folder";

export interface Project {
  name: string;
  /** For display only. */
  path: string;
  branch: string | null;
  /** Kept at the top of the list. */
  pinned: boolean;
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

/** What a tab runs: the shell or an installed coding agent. */
export type Tool = "shell" | "claude" | "codex" | "gemini" | "opencode";

export type FileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted";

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

export interface TerminalSize {
  rows: number;
  cols: number;
}

export interface TerminalEvents {
  output(bytes: Uint8Array): void;
  exit(code: number): void;
}

/** Everything the Carson CLI window may ask of the backend. */
export interface CliApi {
  listSpaces(): Promise<Space[]>;
  /** Asks the user for a folder; resolves to null when they cancel. */
  addSpace(kind: SpaceKind): Promise<number | null>;
  renameSpace(id: number, name: string): Promise<void>;
  removeSpace(id: number): Promise<void>;
  pinProject(target: Target, pinned: boolean): Promise<void>;

  listChanges(target: Target): Promise<Changes>;
  /** Difference between the last commit and the file on disk. */
  readDiff(target: Target, path: string, status: FileStatus): Promise<FileDiff>;

  /** The shell and the agents installed on this computer. */
  listTools(): Promise<Tool[]>;
  openTerminal(target: Target, tool: Tool, size: TerminalSize, events: TerminalEvents): Promise<number>;
  writeTerminal(id: number, data: string): Promise<void>;
  resizeTerminal(id: number, size: TerminalSize): Promise<void>;
  /** Tells the backend how much output is on screen, so it can send more. */
  terminalDrawn(id: number, bytes: number): Promise<void>;
  /** True while the shell runs a command. */
  terminalBusy(id: number): Promise<boolean>;
  closeTerminal(id: number): Promise<void>;
  /** Stores the image in a temporary file and resolves to its path. */
  pasteImage(bytes: Uint8Array): Promise<string>;
}

export const tauriCliApi: CliApi = {
  listSpaces: () => invoke("list_spaces"),
  addSpace: (kind) => invoke("add_space", { kind }),
  renameSpace: (id, name) => invoke("rename_space", { id, name }),
  removeSpace: (id) => invoke("remove_space", { id }),
  pinProject: ({ spaceId, project }, pinned) => invoke("pin_project", { spaceId, project, pinned }),

  listChanges: ({ spaceId, project }) => invoke("list_changes", { spaceId, project }),
  readDiff: ({ spaceId, project }, path, status) => invoke("read_diff", { spaceId, project, path, status }),

  listTools: () => invoke("list_tools"),
  openTerminal: ({ spaceId, project }, tool, { rows, cols }, events) => {
    const onEvent = new Channel<ArrayBuffer | { exit: number }>((message) => {
      if (message instanceof ArrayBuffer) events.output(new Uint8Array(message));
      else events.exit(message.exit);
    });
    return invoke("open_terminal", { spaceId, project, tool, rows, cols, onEvent });
  },
  writeTerminal: (id, data) => invoke("write_terminal", { id, data }),
  resizeTerminal: (id, { rows, cols }) => invoke("resize_terminal", { id, rows, cols }),
  terminalDrawn: (id, bytes) => invoke("terminal_drawn", { id, bytes }),
  terminalBusy: (id) => invoke("terminal_busy", { id }),
  closeTerminal: (id) => invoke("close_terminal", { id }),
  pasteImage: (bytes) => invoke("paste_image", bytes),
};
