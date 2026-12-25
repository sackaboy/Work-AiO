import { h } from "../dom";
import type { FileDiff } from "./api";

/** The lines of a difference; `same` is what to say when there are none. */
export function diffRows(diff: FileDiff, same: string): HTMLElement[] {
  const lines = diff.lines.map((line) =>
    h(
      "div",
      { class: `diff-line ${line.kind}` },
      h("span", { class: "diff-number", text: String(line.number ?? "") }),
      h("span", { class: "diff-sign", text: line.kind === "added" ? "+" : line.kind === "removed" ? "-" : "" }),
      h("span", { class: "diff-text", text: line.kind === "hunk" ? `⋯ ${line.text}` : line.text }),
    ),
  );
  const text = diff.binary ? "Binary file." : diff.truncated ? "The rest is too long to show." : lines.length ? null : same;
  return text ? [...lines, h("p", { class: "changes-note", testid: "diff-note", text })] : lines;
}
