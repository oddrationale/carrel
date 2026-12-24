import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { sameView, type LibrarySearch } from './library-search';
import { keepLeft, openedThere, readLeft, resumeTaken, resuming } from './where-left';

/** How long to wait for enough books to scroll back down to where one was. */
const GIVE_UP_MS = 8_000;

/**
 * Keeps the view one is in, and how far down, for the next opening. When this is that opening, or a return to the
 * library, scrolls back there. Answers with the view that Carrel opened on, when it was not a fresh start.
 */
export function useKeepPlace(person: string | undefined, search: LibrarySearch) {
  const [resumed] = useState(resuming);
  const [opened] = useState(() => (openedThere() ? resuming() : undefined));
  useEffect(() => resumeTaken(), []);
  const restoring = useRef(!!resumed?.y);

  useEffect(() => {
    const y = resumed?.y;
    if (!y) return;
    restoring.current = true;
    const until = Date.now() + GIVE_UP_MS;
    let frame = 0;
    // Someone who starts to look around isn't pulled away.
    const theirs = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    const stop = () => {
      restoring.current = false;
      cancelAnimationFrame(frame);
      for (const e of theirs) window.removeEventListener(e, stop);
    };
    const tick = () => {
      const reach = document.documentElement.scrollHeight - window.innerHeight;
      if (reach >= y) window.scrollTo(0, y);
      // (If there is less here than there was, one stays at the top.)
      if (reach >= y || Date.now() > until) return stop();
      // Lists come a page at a time.
      document.querySelector<HTMLButtonElement>('[data-more-books]:not(:disabled)')?.click();
      frame = requestAnimationFrame(tick);
    };
    for (const e of theirs) window.addEventListener(e, stop, { passive: true });
    frame = requestAnimationFrame(tick);
    return stop;
  }, [resumed]);

  const choosing = !!search.add;
  const view = JSON.stringify({ ...search, add: undefined });
  useLayoutEffect(() => {
    // (Choosing books for a shelf is a task, not a place: one comes back to the shelf.)
    if (!person || choosing) return;
    const here = JSON.parse(view) as LibrarySearch;
    const before = readLeft(person);
    let y = restoring.current && before && sameView(before.search, here) ? before.y : 0;
    keepLeft(person, { search: here, y });
    let timer: number | undefined;
    const write = () => {
      window.clearTimeout(timer);
      timer = undefined;
      keepLeft(person, { search: here, y });
    };
    const onScroll = () => {
      if (restoring.current) return;
      y = Math.round(window.scrollY);
      window.clearTimeout(timer);
      timer = window.setTimeout(write, 200);
    };
    const flush = () => {
      if (timer !== undefined) write();
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [person, view, choosing]);

  return opened;
}
