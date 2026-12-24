/**
 * The server's time, for apps on devices whose own clock may be wrong or may be set while they run. The
 * server tells its time with every answer. From there on a timer counts that nobody can set.
 *
 * An answer takes a while to arrive, and the timer stands still while a device sleeps, so this can be a
 * little early, but never late. A move is never taken for a later one than it was.
 */
export interface Moment {
  /** When it was, by the server's clock: not later than that. */
  at: number;
  /** Whether the server had told its time by then. If not, `at` is the device's own. */
  known: boolean;
  /** The same by the timer, and by the device's own clock. */
  ticks: number;
  own: number;
}

export type ServerClock = ReturnType<typeof createServerClock>;

export function createServerClock(ticks = () => performance.now(), own = () => Date.now()) {
  /** What to add to the timer. Of all answers the largest is the closest. */
  let ahead: number | null = null;
  const time = () => (ahead === null ? own() : ahead + ticks());
  return {
    /** The server said it was this late when it answered. */
    heard(serverTime: number) {
      ahead = Math.max(ahead ?? -Infinity, serverTime - ticks());
    },
    /** Whether the server has told its time yet. */
    get known() {
      return ahead !== null;
    },
    /** Another server. */
    reset() {
      ahead = null;
    },
    now: (): Moment => ({
      at: time(),
      known: ahead !== null,
      ticks: ticks(),
      own: own(),
    }),
    /** When that was, as well as it is known now. */
    timeOf(moment: Moment): number {
      if (ahead === null) return moment.at;
      // The timer misses the time asleep, and the device's clock can have been set. Never less than it was.
      const ago = Math.max(0, ticks() - moment.ticks, own() - moment.own);
      const at = time() - ago;
      return moment.known ? Math.max(moment.at, at) : at;
    },
  };
}
