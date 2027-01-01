/** Somewhere that the user was. */
export interface Visit<P> {
  place: P;
  line: number;
  column: number;
}

const MAX = 100;
/** Moving a little in the same place is no step of its own. */
const NEAR = 8;

export interface History<P> {
  /** Before going from `here` to somewhere else. */
  leave(here: Visit<P> | null): void;
  /** Goes one step, from `here`. `go` tells whether the place is still there; if not, the next one is tried. */
  step(by: -1 | 1, here: Visit<P> | null, go: (to: Visit<P>) => boolean): void;
}

/** The places that were left, to go back to and forward again, like the pages in a browser. */
export function createHistory<P>(isSame: (a: P, b: P) => boolean): History<P> {
  const past: Array<Visit<P>> = [];
  const future: Array<Visit<P>> = [];
  const isNear = (a: Visit<P> | null | undefined, b: Visit<P> | null): boolean =>
    !!a && !!b && isSame(a.place, b.place) && Math.abs(a.line - b.line) <= NEAR;
  return {
    leave(here) {
      if (!here) return;
      future.length = 0;
      if (isNear(past.at(-1), here)) past.pop();
      past.push(here);
      if (past.length > MAX) past.shift();
    },
    step(by, here, go) {
      const [from, to] = by < 0 ? [past, future] : [future, past];
      for (let next = from.pop(); next; next = from.pop()) {
        // It was left for a place nearby, or came back by hand.
        if (isNear(next, here)) continue;
        if (!go(next)) continue;
        if (here) to.push(here);
        return;
      }
    },
  };
}
