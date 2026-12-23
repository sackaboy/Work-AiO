import type { Target } from "./api";

/** One of the views on the right: Files, Changes or Git. */
export interface SidePanel {
  element: HTMLElement;
  /** Shows a project, or nothing. */
  show(target: Target | null): void;
  setOpen(open: boolean): void;
  refresh(): Promise<void>;
}
