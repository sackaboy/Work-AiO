const KEY = "worknoti.detailWidth";
export const DEFAULT_WIDTH = 340;
export const MIN_WIDTH = 280;
const SIDEBAR_AND_MAIN_MIN = 230 + 360;

/** Keeps the panel readable and leaves room for the ticket list. */
export function clampWidth(width: number, viewport = window.innerWidth): number {
  const max = Math.max(MIN_WIDTH, viewport - SIDEBAR_AND_MAIN_MIN);
  return Math.min(max, Math.max(MIN_WIDTH, Math.round(width)));
}

export function loadWidth(): number {
  try {
    const stored = Number(localStorage.getItem(KEY));
    return Number.isFinite(stored) && stored > 0 ? clampWidth(stored) : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

export function saveWidth(width: number): void {
  try {
    localStorage.setItem(KEY, String(width));
  } catch {
    // Not persisted; the width still applies for this session.
  }
}

export function applyWidth(width: number): number {
  const next = clampWidth(width);
  document.documentElement.style.setProperty("--detail-width", `${next}px`);
  return next;
}

export function currentWidth(): number {
  const value = parseInt(document.documentElement.style.getPropertyValue("--detail-width"), 10);
  return Number.isFinite(value) ? value : DEFAULT_WIDTH;
}
