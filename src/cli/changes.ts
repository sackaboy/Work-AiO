import type { ChangedFile, FileStatus } from "./api";

export const STATUS: Record<FileStatus, { letter: string; label: string }> = {
  modified: { letter: "M", label: "Modified" },
  added: { letter: "A", label: "Added" },
  deleted: { letter: "D", label: "Deleted" },
  renamed: { letter: "R", label: "Renamed" },
  untracked: { letter: "U", label: "Untracked" },
  conflicted: { letter: "!", label: "Conflict" },
};

/** The same path can be listed twice: deleted in the index and untracked on disk. */
export const fileKey = (file: ChangedFile): string => `${file.status}:${file.path}`;

export function stageLabel(file: ChangedFile): string {
  if (!file.staged) return "";
  return file.unstaged ? "partly staged" : "staged";
}
