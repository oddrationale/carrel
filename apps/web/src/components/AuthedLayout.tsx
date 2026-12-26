import { useEffect } from 'react';
import { Outlet } from '@tanstack/react-router';
import { onlineManager, useQuery } from '@tanstack/react-query';
import { firstTimeZone, type BookDetail, type Job, type Settings } from '@carrel/shared';
import { api, invalidateLibrary, invalidateStudy, qk, queryClient } from '../lib/api';
import { howSure } from '../lib/how-sure';
import { useSyncTheme } from '../lib/theme';
import { audio } from '../audio/engine';
import { WhoSeesProvider } from './WhoSeesDialog';

const ACTIVE = new Set(['queued', 'running']);

/**
 * A book that comes or goes for someone, or whose things are in another book now, brings or takes their cards in it
 * and its files with it.
 */
const MOVED = new Set([
  'book_shared',
  'book_unshared',
  'book_trashed',
  'book_restored',
  'books_merged',
  'edition_separated',
]);

/** Keep the book page's job line live: replace the job in the cached book, or drop it once finished. */
function applyBookJob(job: Job) {
  if (!job.bookId) return;
  queryClient.setQueryData<BookDetail>(qk.book(job.bookId), (old) => {
    if (!old) return old;
    const rest = old.jobs.filter((j) => j.id !== job.id);
    return { ...old, jobs: ACTIVE.has(job.status) ? [job, ...rest] : rest };
  });
}

/** Changes can have been missed while nothing was heard: so the answers from before count for less, until new ones come. */
function askAgain() {
  howSure.outdate();
  void invalidateLibrary();
  void queryClient.invalidateQueries({ queryKey: qk.bookmarks });
  void queryClient.invalidateQueries({ queryKey: qk.highlights });
}

/** Live updates over SSE: job status and library nudges. */
function useServerEvents() {
  useEffect(() => {
    let es: EventSource | null = null;
    let retry: number | undefined;
    let closed = false;
    let missed = false;
    const connect = () => {
      es = new EventSource(api.eventsUrl(), { withCredentials: true });
      es.onopen = () => {
        if (missed) askAgain();
        missed = false;
      };
      es.addEventListener('job', (e) => {
        try {
          const job = JSON.parse((e as MessageEvent).data) as Job;
          queryClient.setQueryData<{ items: Job[] }>(qk.jobs, (old) => {
            const items = old?.items ? [...old.items] : [];
            const i = items.findIndex((j) => j.id === job.id);
            if (i >= 0) items[i] = job;
            else items.unshift(job);
            return { items };
          });
          applyBookJob(job);
          if (job.status === 'done' || job.status === 'failed') {
            void queryClient.invalidateQueries({ queryKey: qk.sources });
            void queryClient.invalidateQueries({ queryKey: qk.needs });
            void queryClient.invalidateQueries({ queryKey: ['library'] });
          } else {
            void queryClient.invalidateQueries({ queryKey: qk.sources });
          }
        } catch {
          /* ignore malformed */
        }
      });
      es.addEventListener('library', (e) => {
        try {
          const ev = JSON.parse((e as MessageEvent).data) as { reason: string; bookId?: string };
          if (ev.reason === 'bookmarks' || ev.reason === 'highlights') {
            void queryClient.invalidateQueries({ queryKey: qk[ev.reason] });
            return;
          }
          if (ev.reason === 'progress') {
            // Our own saves also come back here; refresh the light-weight lists only.
            void queryClient.invalidateQueries({ queryKey: qk.home });
            if (ev.bookId) void queryClient.invalidateQueries({ queryKey: qk.book(ev.bookId) });
            return;
          }
          // A sign-in link was made for this person.
          if (ev.reason === 'helped') {
            void queryClient.invalidateQueries({ queryKey: qk.me });
            return;
          }
          howSure.outdate(ev.bookId);
          void queryClient.invalidateQueries({ queryKey: ['library'] });
          if (ev.reason === 'needs_look' || ev.reason === 'sources' || ev.reason === 'imported') {
            void queryClient.invalidateQueries({ queryKey: qk.needs });
            void queryClient.invalidateQueries({ queryKey: qk.sources });
          }
          // Changed audio or new sync data: refetch the per-edition track lists, alignments
          // and transcripts too.
          if (
            ev.reason === 'derived_changed' ||
            ev.reason === 'edition_changed' ||
            ev.reason === 'edition_removed' ||
            MOVED.has(ev.reason)
          )
            void queryClient.invalidateQueries({ queryKey: ['edition'] });
          // An agent added or changed cards.
          if (
            ev.reason === 'cards_changed' ||
            ev.reason === 'book_deleted' ||
            ev.reason === 'imported' ||
            MOVED.has(ev.reason)
          )
            void queryClient.invalidateQueries({ queryKey: ['study'] });
        } catch {
          /* ignore */
        }
      });
      es.onerror = () => {
        es?.close();
        missed = true;
        howSure.outdate();
        // It also ends when this browser is signed out from elsewhere. Asking anything tells.
        if (!closed) void api.me().catch(() => {});
        if (!closed) retry = window.setTimeout(connect, 5000);
      };
    };
    connect();
    const online = onlineManager.subscribe((on) => on && askAgain());
    return () => {
      closed = true;
      online();
      window.clearTimeout(retry);
      es?.close();
    };
  }, []);
}

/** Someone's first device says in which time zone their study days are. After that only Settings changes it. */
function useFirstTimeZone(settings: Settings | undefined) {
  const zone = firstTimeZone(settings);
  useEffect(() => {
    if (!zone) return;
    api.updateSettings({ deviceTimeZone: zone }).then(
      (s) => {
        queryClient.setQueryData(qk.settings, s);
        void invalidateStudy();
      },
      () => {
        /* the next visit tries again */
      },
    );
  }, [zone]);
}

export function AuthedLayout() {
  useServerEvents();
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings });
  useSyncTheme(settings.data?.theme);
  useFirstTimeZone(settings.data);
  useEffect(() => {
    void audio.restore();
  }, []);
  return (
    <WhoSeesProvider>
      <Outlet />
    </WhoSeesProvider>
  );
}
