import { diff } from "@codemirror/merge";
import { Text } from "@codemirror/state";

export interface LineChange {
  from: number;
  to: number;
  insert: Text;
}

/** For files that are different nearly everywhere: then the result is less exact, but there at once. */
const LIMITS = { scanLimit: 1000, timeout: 200 };

/** The changes that make `before` into `after`, line by line, so that what belongs to a line can stay with it. */
export function lineChanges(before: Text, after: Text): LineChange[] {
  const [old, next] = [before.toJSON(), after.toJSON()];
  // Each different line becomes one letter, and then lines are compared like letters.
  const letters = new Map<string, string>();
  const letterOf = (line: string): string => {
    let letter = letters.get(line);
    // Not those that only count in pairs.
    if (letter === undefined) letters.set(line, (letter = String.fromCharCode(letters.size + (letters.size < 0xd800 ? 0 : 0x800))));
    return letter;
  };
  const [a, b] = [old.map(letterOf).join(""), next.map(letterOf).join("")];
  const changes: LineChange[] = [];
  const add = (from: number, to: number, lines: string[]): void => void changes.push({ from, to, insert: Text.of(lines) });
  for (const { fromA, toA, fromB, toB } of diff(a, b, LIMITS)) {
    const both = Math.min(toA - fromA, toB - fromB);
    for (let index = 0; index < both; index += 1) {
      const line = before.line(fromA + index + 1);
      const text = next[fromB + index];
      if (line.text === text) continue;
      const shorter = Math.min(line.length, text.length);
      let start = 0;
      while (start < shorter && line.text[start] === text[start]) start += 1;
      let end = 0;
      while (end < shorter - start && line.text[line.length - 1 - end] === text[text.length - 1 - end]) end += 1;
      add(line.from + start, line.to - end, [text.slice(start, text.length - end)]);
    }
    const gone = toA - fromA - both;
    const more = next.slice(fromB + both, toB);
    if (!gone && !more.length) continue;
    // Behind the line before them, or in front of the first line.
    const first = fromA + both;
    if (first) add(before.line(first).to, before.line(first + gone).to, gone ? [""] : ["", ...more]);
    else add(0, gone ? before.line(gone + 1).from : 0, gone ? [""] : [...more, ""]);
  }
  return changes;
}
