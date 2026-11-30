const pad = (value: number): string => String(value).padStart(2, "0");

export interface LocalParts {
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
}

export function localParts(date: Date): LocalParts {
  return {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  };
}

/** Local wall-clock date and time to the UTC instant, or null if it is not a real moment. */
export function localToUtcIso(date: string, time: string): string | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const [year, month, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const [hours, minutes] = [Number(t[1]), Number(t[2])];
  if (hours > 23 || minutes > 59) return null;
  const local = new Date(year, month - 1, day, hours, minutes, 0, 0);
  if (local.getFullYear() !== year || local.getMonth() !== month - 1 || local.getDate() !== day) {
    return null;
  }
  return local.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function utcIsoToLocalParts(iso: string): LocalParts | null {
  const instant = new Date(iso);
  return Number.isNaN(instant.getTime()) ? null : localParts(instant);
}

/** e.g. "UTC+07:00"; shown next to every time input so the zone is never implicit. */
export function utcOffsetLabel(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const magnitude = Math.abs(offset);
  return `UTC${sign}${pad(Math.floor(magnitude / 60))}:${pad(magnitude % 60)}`;
}

export function startOfToday(now: Date): LocalParts {
  return { date: localParts(now).date, time: "00:00" };
}
