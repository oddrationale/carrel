/**
 * The server's time, for apps on devices whose own clock may be wrong or may be set while they run. The
 * server tells its time with every answer. From there on a timer counts that nobody can set.
 *
 * An answer takes a while to arrive, and the timer stands still while a device sleeps, so this can be a
 * little early, but never late. A move is never taken for a later one than it was.
 */
export interface Moment {
  /** When it was, by the server's clock: not later than that. (By the device's own while `diff` is null.) */
  at: number;
  /** The same by the device's own clock, which runs on while the device sleeps or is off, but can be set. */
  own: number;
  /** How far the server's clock was ahead of that when the server was last heard. Null before that. */
  diff: number | null;
  /** The same by the timer. Unknown for a moment from another window, or from before the app was closed. */
  ticks?: number;
}

/** Two answers can put the server's clock this far apart, by the time they were on their way. */
const SLACK_MS = 60_000;

export type ServerClock = ReturnType<typeof createServerClock>;

export function createServerClock(ticks = () => performance.now(), own = () => Date.now()) {
  /** What to add to the timer. Of all answers the largest is the closest. */
  let ahead: number | null = null;
  /** When the server was last heard, and what that said about the device's clock. */
  let last: { ticks: number; own: number; diff: number } | null = null;
  const time = () => (ahead === null ? own() : ahead + ticks());

  /**
   * Whether the server was heard after that moment. Only then more can be known of it than at the moment. (A
   * moment that seems yet to come is from before the device's clock was set back.)
   */
  const heardSince = (moment: Moment): boolean => {
    if (!last) return false;
    if (moment.ticks !== undefined) return last.ticks >= moment.ticks;
    return last.own >= moment.own || moment.own > own();
  };

  return {
    /** The server said it was this late when it answered. */
    heard(serverTime: number) {
      ahead = Math.max(ahead ?? -Infinity, serverTime - ticks());
      last = { ticks: ticks(), own: own(), diff: time() - own() };
    },
    /** Whether the server has told its time yet. */
    get known() {
      return ahead !== null;
    },
    /** Another server. */
    reset() {
      ahead = null;
      last = null;
    },
    now: (): Moment => ({ at: time(), own: own(), diff: last?.diff ?? null, ticks: ticks() }),
    heardSince,
    /**
     * When that was, as well as it is known now. Never later than it was, unless the device's clock was set
     * twice, or before the server was heard for the first time.
     *
     * The timer misses the time asleep, so the device's clock has to say how long ago it was. It can if it is
     * as far from the server's now as it was before the moment. If not, it was set in between, before the
     * moment or after it. Then it is the earlier of the two, unless that can't be.
     */
    timeOf(moment: Moment): number {
      if (!last || !heardSince(moment)) return moment.at;
      const { diff } = last;
      const passed = moment.ticks === undefined ? 0 : ticks() - moment.ticks;
      const latest = time() - passed;
      if (moment.diff === null) return Math.min(moment.own + diff, latest);
      // Awake all the time, and nobody has set the clock: then the timer is right.
      const awake = moment.ticks !== undefined && Math.abs(own() - moment.own - passed) < 1000;
      if (awake && Math.abs(diff - moment.diff) < SLACK_MS) return Math.max(moment.at, latest);
      const can = [moment.own + moment.diff, moment.own + diff].filter(
        (t) => t > moment.at - SLACK_MS && t < latest + SLACK_MS,
      );
      return Math.max(moment.at, Math.min(latest, ...(can.length ? can : [moment.at])));
    },
  };
}
