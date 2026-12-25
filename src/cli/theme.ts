import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { color, oneDarkHighlightStyle, oneDarkTheme } from "@codemirror/theme-one-dark";
import type { ITheme } from "@xterm/xterm";

/** The names that plugins have for the colours of code. */
const CODE_COLORS = new Map([
  [color.violet, "keyword"],
  [color.coral, "name"],
  [color.malibu, "function"],
  [color.whiskey, "constant"],
  [color.ivory, "text"],
  [color.chalky, "type"],
  [color.cyan, "operator"],
  [color.stone, "comment"],
  [color.sage, "string"],
  [color.invalid, "invalid"],
]);

/** One Dark, unless the theme of a plugin sets `--code-…`. Open files then change with it. */
export const codeColors: Extension = [
  // Text that is of no kind has the colour of the editor itself.
  EditorView.theme({ "&": { color: `var(--code-text, ${color.ivory})` } }, { dark: true }),
  oneDarkTheme,
  syntaxHighlighting(
    HighlightStyle.define(
      oneDarkHighlightStyle.specs.map((spec) => {
        const name = CODE_COLORS.get(spec.color as string);
        return name ? { ...spec, color: `var(--code-${name}, ${spec.color})` } : spec;
      }),
    ),
  ),
];

export const terminalTheme: ITheme = {
  background: "#24262d",
  foreground: "#e6e7ec",
  cursor: "#f0f1f5",
  cursorAccent: "#24262d",
  selectionBackground: "#4a5a86",
  black: "#3b3e4a",
  red: "#ff6b81",
  green: "#8be36b",
  yellow: "#ffd166",
  blue: "#6ea8ff",
  magenta: "#d58bff",
  cyan: "#5fe0e6",
  white: "#d5d7e0",
  brightBlack: "#8e92a3",
  brightRed: "#ff8fa0",
  brightGreen: "#aef58f",
  brightYellow: "#ffe08a",
  brightBlue: "#94c0ff",
  brightMagenta: "#e5b0ff",
  brightCyan: "#92f1f4",
  brightWhite: "#ffffff",
};
