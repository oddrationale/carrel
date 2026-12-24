import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { readOnFrom } from '@carrel/shared';
import { api, qk } from './api';

/** What a reader (of EPUBs or PDFs) says about where it is. */
export interface PlaceNow {
  locator: { cfi?: string; href: string; fraction: number };
  fraction: number;
  chapterLabel: string;
}

/**
 * Saves the reading place while someone reads: a moment after they stop moving, and when they leave.
 * Tell it about every move with `moved`, after `begin`. `flush` is called before saving, for a reader that
 * tells its moves a little late: it can still call `moved`.
 */
export function useSavePlace(editionId: string, bookId: string | undefined, flush?: () => void) {
  const qc = useQueryClient();
  const latest = useRef<PlaceNow | null>(null);
  const flushRef = useRef(flush);
  flushRef.current = flush;
  /** Moves before this moment weren't made by the reader. */
  const saveAfter = useRef(0);
  const dirty = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const visiting = useRef(false);
  const visited = useRef<number | null>(null);

  const saveNow = useCallback(
    async (keepalive = false) => {
      flushRef.current?.();
      const e = latest.current;
      if (!e || !dirty.current) return;
      dirty.current = false;
      window.clearTimeout(timer.current);
      const body = {
        locator: {
          editionId,
          ...(e.locator.cfi ? { cfi: e.locator.cfi } : {}),
          href: e.locator.href,
          fraction: e.locator.fraction,
        },
        fraction: Math.max(0, Math.min(1, e.fraction)),
        label: e.chapterLabel || '',
        clientUpdatedAt: new Date().toISOString(),
        device: 'Web',
      };
      try {
        if (keepalive) {
          await fetch(`/api/v1/progress/${encodeURIComponent(editionId)}`, {
            method: 'PUT',
            credentials: 'include',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
        } else {
          await api.putProgress(editionId, body);
          if (bookId) void qc.invalidateQueries({ queryKey: qk.book(bookId) });
          void qc.invalidateQueries({ queryKey: qk.home });
        }
      } catch {
        dirty.current = true;
      }
    },
    [bookId, editionId, qc],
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
    // A search hit or citation is a visit: the saved place stays until they read on from it.
    visiting.current = visit;
    visited.current = null;
    saveAfter.current = visit ? Number.POSITIVE_INFINITY : 0;
  }, []);

  const moved = useCallback(
    (e: PlaceNow) => {
      latest.current = e;
      if (visiting.current) {
        if (Date.now() < saveAfter.current || visited.current === null)
          visited.current = e.fraction;
        if (!readOnFrom(visited.current, e.fraction)) return;
        visiting.current = false;
      }
      if (Date.now() < saveAfter.current) return;
      dirty.current = true;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void saveNow(false), 1500);
    },
    [saveNow],
  );

  return { saveNow, begin, moved, saveAfter };
}
