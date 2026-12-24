const TOKEN = /"(?:\\.|[^"\\])*"|[{}[\]:,]|[^\s{}[\]:,"]+/g;

/**
 * Puts each value on a line of its own, or gives null for what is not JSON. The values stay as they are written:
 * as numbers of JavaScript, long ids would lose their last digits.
 */
export function formatJson(text: string): string | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  const tokens = text.match(TOKEN) ?? [];
  const parts: string[] = [];
  let depth = 0;
  const newLine = (): string => `\n${"  ".repeat(depth)}`;
  tokens.forEach((token, index) => {
    if (token === "{" || token === "[") {
      parts.push(token);
      if (/^[}\]]$/.test(tokens[index + 1])) return;
      depth += 1;
      parts.push(newLine());
    } else if (token === "}" || token === "]") {
      if (!/^[{[]$/.test(tokens[index - 1])) {
        depth -= 1;
        parts.push(newLine());
      }
      parts.push(token);
    } else if (token === ",") parts.push(token, newLine());
    else parts.push(token === ":" ? ": " : token);
  });
  return parts.join("");
}
