/** Daily notes and templates, written as in Obsidian. */

const two = (value: number): string => String(value).padStart(2, "0");

/** Knows the usual parts of the formats of Moment; `[text]` stays as it is. */
export function formatDate(format: string, date: Date): string {
  const name = (options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat("en-US", options).format(date);
  const parts: Record<string, () => string> = {
    YYYY: () => String(date.getFullYear()),
    YY: () => two(date.getFullYear() % 100),
    MMMM: () => name({ month: "long" }),
    MMM: () => name({ month: "short" }),
    MM: () => two(date.getMonth() + 1),
    M: () => String(date.getMonth() + 1),
    dddd: () => name({ weekday: "long" }),
    ddd: () => name({ weekday: "short" }),
    DD: () => two(date.getDate()),
    D: () => String(date.getDate()),
    HH: () => two(date.getHours()),
    H: () => String(date.getHours()),
    hh: () => two(date.getHours() % 12 || 12),
    h: () => String(date.getHours() % 12 || 12),
    mm: () => two(date.getMinutes()),
    ss: () => two(date.getSeconds()),
    A: () => (date.getHours() < 12 ? "AM" : "PM"),
  };
  return format.replace(/\[([^\]]*)\]|YYYY|YY|M{1,4}|d{3,4}|D{1,2}|H{1,2}|h{1,2}|mm|ss|A/g, (part, text?: string) =>
    text === undefined ? parts[part]() : text,
  );
}

/** Fills in `{{title}}`, `{{date}}`, `{{time}}` and formats such as `{{date:DD/MM/YYYY}}`. */
export function fillTemplate(template: string, title: string, date: Date): string {
  return template.replace(/\{\{\s*(title|date|time)\s*(?::([^}]+))?\}\}/gi, (_, name: string, format?: string) => {
    if (name.toLowerCase() === "title") return title;
    return formatDate(format?.trim() ?? (name.toLowerCase() === "date" ? "YYYY-MM-DD" : "HH:mm"), date);
  });
}
