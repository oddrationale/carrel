/** How long after the last touch the screen is left to the phone's own timeout. */
export const SCREEN_IDLE_MS = 10 * 60_000;

/**
 * Until when the screen stays on while a book is open: for a while after the last touch or page turn,
 * and all the time while it is read along. `hold` is called when that changes.
 */
export function screenAwake(hold: (on: boolean) => void, idleMs = SCREEN_IDLE_MS) {
  let shown = false;
  let playing = false;
  let held = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const set = (on: boolean) => {
    if (on !== held) hold((held = on));
  };
  /** Starts over, from now. */
  const again = () => {
    clearTimeout(timer);
    set(shown);
    if (shown && !playing) timer = setTimeout(() => set(false), idleMs);
  };
  return {
    /** A touch, page turn, scroll or key. */
    touched: again,
    /** The read-along is playing. */
    playing(now: boolean) {
      if (now === playing) return;
      playing = now;
      again();
    },
    /** The book is open in front. */
    shown(now: boolean) {
      if (now === shown) return;
      shown = now;
      again();
    },
  };
}
