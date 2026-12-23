/** Output this soon after typing or resizing is only the answer to that. */
const ECHO_MS = 400;
/** Agents redraw their progress many times a second, so a longer silence means they wait. */
const QUIET_MS = 2000;

export interface Activity {
  /** The user typed, or the terminal changed size. */
  touched(): void;
  printed(): void;
  working(): boolean;
}

/** Tells whether a program works by itself, from when it prints. */
export function createActivity(now: () => number = Date.now): Activity {
  let touchedAt = -Infinity;
  let workedAt = -Infinity;
  return {
    touched() {
      touchedAt = now();
    },
    printed() {
      if (now() - touchedAt > ECHO_MS) workedAt = now();
    },
    working: () => now() - workedAt < QUIET_MS,
  };
}
