import { screenAwake } from '@carrel/client';
import { useEffect, useRef, useState } from 'react';

const INPUT = ['pointerdown', 'keydown', 'wheel'] as const;

/**
 * The screen stays on while this reader is open (see `screenAwake`), with the Screen Wake Lock API.
 * A browser without it, or one that says no, leaves the screen as it is.
 */
export function useReadingAwake(playing = false) {
  const now = useRef<ReturnType<typeof makeAwake> | null>(null);
  // (Stable, so the reader can keep it from when it was opened.)
  const [awake] = useState(() => ({
    touched: () => now.current?.touched(),
    watch: (doc: Document) => now.current?.watch(doc),
  }));
  useEffect(() => {
    const made = makeAwake();
    now.current = made;
    return () => {
      made.end();
      now.current = null;
    };
  }, []);
  useEffect(() => now.current?.playing(playing), [playing]);
  return awake;
}

function makeAwake() {
  let lock: WakeLockSentinel | null = null;
  let wanted = false;
  let asking = false;
  const ask = async () => {
    if (!wanted || asking || (lock && !lock.released)) return;
    asking = true;
    try {
      lock = await navigator.wakeLock.request('screen');
      if (!wanted) await lock.release();
    } catch {
      // Not in this browser, or not now (low battery). The next touch asks again.
    }
    asking = false;
  };
  const screen = screenAwake((on) => {
    wanted = on;
    if (on) void ask();
    else void lock?.release().catch(() => {});
  });
  // The browser lets go by itself when the page is hidden, and can at other times.
  const touched = () => {
    screen.touched();
    void ask();
  };
  const look = () => screen.shown(document.visibilityState === 'visible');
  const gone = new AbortController();
  const watch = (target: EventTarget) => {
    for (const type of INPUT)
      target.addEventListener(type, touched, { capture: true, passive: true, signal: gone.signal });
  };
  watch(window);
  document.addEventListener('visibilitychange', look, { signal: gone.signal });
  look();
  return {
    touched,
    watch,
    playing: (on: boolean) => screen.playing(on),
    end() {
      gone.abort();
      screen.shown(false);
    },
  };
}
