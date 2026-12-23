/** Matching of names as in IntelliJ: "orsi" and "OrSeIm" both find OrderServiceImpl. */

const isHump = (name: string, index: number): boolean => {
  if (index === 0) return true;
  const letter = name[index];
  const before = name[index - 1];
  if (!/[\p{L}\p{N}]/u.test(letter)) return false;
  return !/[\p{L}\p{N}]/u.test(before) || (letter !== letter.toLowerCase() && before === before.toLowerCase());
};

function matchHumps(name: string, lower: string, query: string, from: number, at: number): boolean {
  if (at === query.length) return true;
  // Go on in the same word …
  if (from < name.length && lower[from] === query[at] && matchHumps(name, lower, query, from + 1, at + 1)) return true;
  // … or jump to the start of a later one.
  for (let index = Math.max(from, 0); index < name.length; index += 1) {
    if (isHump(name, index) && lower[index] === query[at] && index !== from) {
      if (matchHumps(name, lower, query, index + 1, at + 1)) return true;
    }
  }
  return false;
}

/** How well a name matches; 0 means not at all. */
export function matchName(name: string, query: string): number {
  const wanted = query.toLowerCase().replace(/\s+/g, "");
  if (!wanted) return 1;
  const lower = name.toLowerCase();
  // Shorter names are closer to what was typed.
  const closeness = Math.max(0, 10 - (name.length - wanted.length) / 5);
  if (lower === wanted) return 200;
  if (lower.startsWith(wanted)) return 150 + closeness;
  const first = name.split("").findIndex((_, index) => isHump(name, index) && lower[index] === wanted[0]);
  if (wanted.length <= 40 && first >= 0 && matchHumps(name, lower, wanted, first, 0)) return (first === 0 ? 120 : 90) + closeness;
  return lower.includes(wanted) ? 60 + closeness : 0;
}

/** Best matches first. `limit` keeps the list quick to draw. */
export function bestMatches<T>(items: T[], query: string, name: (item: T) => string, limit: number): T[] {
  return items
    .map((item) => ({ item, score: matchName(name(item), query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ item }) => item);
}

// ---------- endpoints ----------

export interface EndpointQuery {
  /** Empty means every method. */
  method: string;
  url: string;
}

/** Reads `POST /orders/{}/cancel`, a path, or a whole address with its host and parameters. */
export function endpointQuery(text: string): EndpointQuery {
  const [, method = "", rest = ""] = /^(?:(get|post|put|delete|patch|head|options)(?:\s+|$))?(.*)$/i.exec(text.trim()) ?? [];
  const url = rest.replace(/^[a-z]+:\/\/[^/]*/i, "").replace(/[?#].*$/, "");
  return { method: method.toUpperCase(), url: url.trim().toLowerCase() };
}

/** Splits at slashes, but not inside `{name:pattern}`. */
function segments(url: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const letter of url) {
    if (letter === "{") depth += 1;
    if (letter === "}") depth -= 1;
    if (letter === "/" && depth <= 0) parts.push("");
    else parts[parts.length - 1] += letter;
  }
  return parts.filter(Boolean);
}

const variableName = (segment: string): string => segment.replace(/^\{|\}$/g, "").split(":")[0];

/** How well one part of a path matches; 0 means not at all. `open` is still being typed at that end. */
function matchSegment(part: string, wanted: string, open: { start: boolean; end: boolean }): number {
  const variable = part.includes("{") || part.includes("*");
  if (wanted.startsWith("{")) {
    if (!variable) return 0;
    const name = variableName(wanted);
    // Another name is the same endpoint all the same.
    return name && variableName(part).startsWith(name) ? 4 : 2;
  }
  if (part === wanted) return 4;
  if (variable) return 1;
  if (open.start && open.end) return part.includes(wanted) ? 3 : 0;
  return (open.end && part.startsWith(wanted)) || (open.start && part.endsWith(wanted)) ? 3 : 0;
}

/** How well the path of an endpoint matches; 0 means not at all. */
function matchUrl(url: string, wanted: string): number {
  const parts = segments(url.toLowerCase());
  const query = segments(wanted);
  if (!query.length) return 1;
  // In "/{}/list" the variables are marked, so "list" is not the value of one.
  const marked = wanted.includes("{");
  let best = 0;
  for (let from = 0; from + query.length <= parts.length; from += 1) {
    const scores = query.map((segment, index) =>
      matchSegment(parts[from + index], segment, {
        start: index === 0 && !wanted.startsWith("/"),
        end: index === query.length - 1 && !wanted.endsWith("/"),
      }),
    );
    // A real value fits every variable, so something else has to match too.
    if (scores.includes(0) || scores.every((score) => score === 1) || (marked && scores.includes(1))) continue;
    const average = scores.reduce((sum, score) => sum + score, 0) / scores.length;
    const whole = (from === 0 ? 1 : 0) + (from + query.length === parts.length ? 1 : 0);
    best = Math.max(best, average + whole / 2);
  }
  return best;
}

/** Best matches first, calls to other services after the endpoints of the project. */
export function bestEndpoints<T extends { method: string; url: string; client: boolean }>(
  items: T[],
  query: EndpointQuery,
  limit: number,
): T[] {
  return items
    .filter(({ method }) => !query.method || method === "ANY" || method.split(",").includes(query.method))
    .map((item) => ({ item, score: matchUrl(item.url, query.url) }))
    .filter(({ score }) => score > 0)
    .sort(
      (a, b) => Number(a.item.client) - Number(b.item.client) || b.score - a.score || a.item.url.length - b.item.url.length,
    )
    .slice(0, limit)
    .map(({ item }) => item);
}
