import { describe, expect, it } from "vitest";

import { localToUtcIso, startOfToday, utcIsoToLocalParts, utcOffsetLabel } from "../time";

// vite.config.ts pins TZ to Asia/Ho_Chi_Minh (UTC+07:00, no daylight saving).

describe("local <-> UTC helpers", () => {
  it("converts a local date and time to the UTC instant", () => {
    expect(localToUtcIso("2026-11-30", "09:00")).toBe("2026-11-30T02:00:00Z");
    expect(localToUtcIso("2026-12-01", "00:00")).toBe("2026-11-30T17:00:00Z");
  });

  it("converts a stored UTC instant back to local date and time", () => {
    expect(utcIsoToLocalParts("2026-11-30T02:00:00Z")).toEqual({ date: "2026-11-30", time: "09:00" });
    expect(utcIsoToLocalParts("2026-11-30T20:30:00Z")).toEqual({ date: "2026-12-01", time: "03:30" });
  });

  it("round-trips without drifting", () => {
    const parts = utcIsoToLocalParts("2026-11-30T02:00:00Z")!;
    expect(localToUtcIso(parts.date, parts.time)).toBe("2026-11-30T02:00:00Z");
  });

  it("rejects empty, malformed and impossible values", () => {
    expect(localToUtcIso("", "09:00")).toBeNull();
    expect(localToUtcIso("2026-11-30", "")).toBeNull();
    expect(localToUtcIso("2026-02-31", "09:00")).toBeNull();
    expect(localToUtcIso("2026-11-30", "25:00")).toBeNull();
    expect(localToUtcIso("not-a-date", "09:00")).toBeNull();
    expect(utcIsoToLocalParts("garbage")).toBeNull();
  });

  it("labels the offset so the zone is never ambiguous", () => {
    expect(utcOffsetLabel(new Date("2026-11-30T02:00:00Z"))).toBe("UTC+07:00");
  });

  it("finds local midnight for 'start of today'", () => {
    // 20:00Z is already the next day in UTC+07:00.
    expect(startOfToday(new Date("2026-11-30T20:00:00Z"))).toEqual({ date: "2026-12-01", time: "00:00" });
  });
});
