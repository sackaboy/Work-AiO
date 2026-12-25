/** Daily notes and templates, written as in Obsidian. */

import type { Habits } from "./api";

const two = (value: number): string => String(value).padStart(2, "0");

const DAY_MS = 86_400_000;
const PART =
  /\[([^\]]*)\]|YYYY|YY|Qo?|Mo|M{1,4}|DDDo|Do|D{1,4}|do|d{1,4}|E|e|wo|ww?|Wo|WW?|gggg|gg|GGGG|GG|HH?|hh?|kk?|mm?|ss?|A|a/g;

const dayOfYear = (date: Date): number =>
  Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 1)) / DAY_MS) + 1;

/** The week belongs to the year of its last day, or, with those of ISO, of its Thursday. */
function weekOf(date: Date, iso: boolean): { week: number; year: number } {
  const ahead = iso ? 4 - (date.getDay() || 7) : 6 - date.getDay();
  const decides = new Date(date.getFullYear(), date.getMonth(), date.getDate() + ahead);
  return { week: Math.ceil(dayOfYear(decides) / 7), year: decides.getFullYear() };
}

function ordinal(value: number): string {
  const teen = value % 100 > 10 && value % 100 < 14;
  return `${value}${(!teen && ["", "st", "nd", "rd"][value % 10]) || "th"}`;
}

/** Knows the parts of the formats of Moment in English, but not time zones; `[text]` stays as it is. */
export function formatDate(format: string, date: Date): string {
  const name = (options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat("en-US", options).format(date);
  const [year, month, day, weekday] = [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getDay()];
  const [hour, minute, second] = [date.getHours(), date.getMinutes(), date.getSeconds()];
  const quarter = Math.ceil(month / 3);
  const [own, iso] = [weekOf(date, false), weekOf(date, true)];
  const half = hour < 12 ? "AM" : "PM";
  const parts: Record<string, string | number> = {
    YYYY: year,
    YY: two(year % 100),
    Q: quarter,
    Qo: ordinal(quarter),
    MMMM: name({ month: "long" }),
    MMM: name({ month: "short" }),
    MM: two(month),
    M: month,
    Mo: ordinal(month),
    DDDD: String(dayOfYear(date)).padStart(3, "0"),
    DDDo: ordinal(dayOfYear(date)),
    DDD: dayOfYear(date),
    DD: two(day),
    Do: ordinal(day),
    D: day,
    dddd: name({ weekday: "long" }),
    ddd: name({ weekday: "short" }),
    dd: name({ weekday: "short" }).slice(0, 2),
    do: ordinal(weekday),
    d: weekday,
    e: weekday,
    E: weekday || 7,
    gggg: own.year,
    gg: two(own.year % 100),
    ww: two(own.week),
    wo: ordinal(own.week),
    w: own.week,
    GGGG: iso.year,
    GG: two(iso.year % 100),
    WW: two(iso.week),
    Wo: ordinal(iso.week),
    W: iso.week,
    HH: two(hour),
    H: hour,
    hh: two(hour % 12 || 12),
    h: hour % 12 || 12,
    kk: two(hour || 24),
    k: hour || 24,
    mm: two(minute),
    m: minute,
    ss: two(second),
    s: second,
    A: half,
    a: half.toLowerCase(),
  };
  return format.replace(PART, (part, text?: string) => text ?? String(parts[part]));
}

/** Fills in `{{title}}`, `{{date}}`, `{{time}}` and formats such as `{{date:DD/MM/YYYY}}`. */
export function fillTemplate(template: string, title: string, date: Date, own: Partial<Pick<Habits, "date_format" | "time_format">> = {}): string {
  return template.replace(/\{\{\s*(title|date|time)\s*(?::([^}]+))?\}\}/gi, (_, name: string, format?: string) => {
    if (name.toLowerCase() === "title") return title;
    return formatDate(format?.trim() ?? (name.toLowerCase() === "date" ? (own.date_format ?? "YYYY-MM-DD") : (own.time_format ?? "HH:mm")), date);
  });
}
