import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { followReading, type Moment } from '@carrel/client';
import { qk } from './api';
import { places } from './places';

/** What a reader (of EPUBs or PDFs) says about where it is. */
export interface PlaceNow {
  locator: { cfi?: string; href: string; fraction: number; para?: number };
  fraction: number;
  chapterLabel: string;
  /** The person moved there. False when it was only opened there, or laid out again. */
  moved: boolean;
}

/**
 * Saves the reading place while someone reads: a moment after they stop moving, and when they leave.
 * Tell it about every place the reader reports with `placed`, after `begin`. `flush` is called before saving,
 * for a reader that tells its moves a little late: it can still call `placed`.
 */
export function useSavePlace(editionId: string, bookId: string | undefined, flush: () => void) {
  const qc = useQueryClient();
  const flushRef = useRef(flush);
  flushRef.current = flush;
  /** Where they moved to, and when, until it is saved. */
  const latest = useRef<{ place: PlaceNow; at: Moment } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const isReading = useRef(followReading(false));

  const keep = useCallback(() => {
    flushRef.current();
    window.clearTimeout(timer.current);
    if (!latest.current) return;
    const { place, at } = latest.current;
    latest.current = null;
    const { cfi, href, fraction, para } = place.locator;
    places.keep(
      {
        locator: { editionId, ...(cfi ? { cfi } : {}), href, fraction, para },
        fraction: Math.max(0, Math.min(1, place.fraction)),
        label: place.chapterLabel || '',
        device: 'Web',
      },
      at,
    );
  }, [editionId]);
  // The session can end before the moment to save has come.
  useEffect(() => places.beforeEnd(keep), [keep]);

  const saveNow = useCallback(
    async (leaving = false) => {
      keep();
      if (!(await places.send(editionId, leaving)) || leaving) return;
      if (bookId) void qc.invalidateQueries({ queryKey: qk.book(bookId) });
      void qc.invalidateQueries({ queryKey: qk.home });
    },
    [bookId, editionId, keep, qc],
  );

  useEffect(() => {
    const onHide = () => void saveNow(true);
    const onVis = () => document.visibilityState === 'hidden' && void saveNow(true);
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [saveNow]);
  // While the pages are still there. Afterwards the reader can't tell where it was.
  useLayoutEffect(() => () => void saveNow(false), [saveNow]);

  /** The book is being opened: at the saved place, or (`visit`) at a link to somewhere in it. */
  const begin = useCallback((visit: boolean) => {
    isReading.current = followReading(visit);
  }, []);

  const placed = useCallback(
    (place: PlaceNow) => {
      if (!isReading.current(place)) return;
      latest.current = { place, at: places.moved() };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void saveNow(false), 1500);
    },
    [saveNow],
  );

  return { saveNow, begin, placed };
}
