import { useEffect, useRef } from 'react';
import { Outlet, useRouter } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { BookDetail, Job } from '@carrel/shared';
import { api, qk, queryClient } from '../lib/api';
import { useSyncTheme } from '../lib/theme';
import { audio } from '../audio/engine';
import { useSnack } from './Snackbar';
import { usd } from '../lib/money';

const ACTIVE = new Set(['queued', 'running', 'paused']);

/** Keep the book page's job card live: replace the job in the cached book (or drop it once it has finished). */
function applyNarrationJob(job: Job) {
  if (!job.bookId) return;
  queryClient.setQueryData<BookDetail>(qk.book(job.bookId), (old) => {
    if (!old) return old;
    const rest = old.jobs.filter((j) => j.id !== job.id);
    return { ...old, jobs: ACTIVE.has(job.status) ? [job, ...rest] : rest };
  });
  void queryClient.invalidateQueries({ queryKey: qk.spending });
  if (!ACTIVE.has(job.status))
    void queryClient.invalidateQueries({ queryKey: qk.book(job.bookId) });
}

/** Tell the owner when a narration finishes, pauses at its ceiling or fails (Stop says its own thing). */
function useNarrationNotices() {
  const say = useSnack();
  const router = useRouter();
  const seen = useRef(new Map<string, string>());
  return (job: Job) => {
    if (job.kind !== 'narration') return;
    const before = seen.current.get(job.id);
    seen.current.set(job.id, job.status);
    if (before === job.status) return;
    const open = job.bookId
      ? () => void router.navigate({ to: '/books/$bookId', params: { bookId: job.bookId! } })
      : undefined;
    const onThatBook = job.bookId && router.state.location.pathname === `/books/${job.bookId}`;
    if (job.status === 'done')
      say(
        'The new audiobook is ready, with read-along.',
        onThatBook ? undefined : 'Open',
        onThatBook ? undefined : open,
      );
    else if (job.status === 'paused' && job.pauseReason === 'ceiling' && !onThatBook)
      say(
        `Making the audiobook paused at its ${usd(job.ceilingUsd ?? 0, { whole: true })} limit.`,
        'Open',
        open,
      );
    else if (job.status === 'paused' && job.pauseReason === 'credits' && !onThatBook)
      say('Making the audiobook paused: OpenRouter is out of credit.', 'Open', open);
    else if (job.status === 'paused' && job.pauseReason === 'error' && !onThatBook)
      say('Making the audiobook paused after a voice service error.', 'Open', open);
    else if (job.status === 'failed')
      say(
        `The audiobook couldn’t be made. ${job.error ?? ''}`.trim(),
        open && !onThatBook ? 'Open' : undefined,
        open,
      );
  };
}

/** Live updates over SSE: job status and library nudges. */
function useServerEvents() {
  const notice = useNarrationNotices();
  const noticeRef = useRef(notice);
  noticeRef.current = notice;
  useEffect(() => {
    let es: EventSource | null = null;
    let retry: number | undefined;
    let closed = false;
    const connect = () => {
      es = new EventSource(api.eventsUrl(), { withCredentials: true });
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
          if (job.kind === 'narration') {
            applyNarrationJob(job);
            noticeRef.current(job);
          }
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
          if (ev.reason === 'progress') {
            // Our own saves also come back here; refresh the light-weight lists only.
            void queryClient.invalidateQueries({ queryKey: qk.home });
            if (ev.bookId) void queryClient.invalidateQueries({ queryKey: qk.book(ev.bookId) });
            return;
          }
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
            ev.reason === 'edition_removed'
          )
            void queryClient.invalidateQueries({ queryKey: ['edition'] });
          if (ev.reason === 'book_deleted' || ev.reason === 'imported')
            void queryClient.invalidateQueries({ queryKey: ['study'] });
        } catch {
          /* ignore */
        }
      });
      es.onerror = () => {
        es?.close();
        if (!closed) retry = window.setTimeout(connect, 5000);
      };
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(retry);
      es?.close();
    };
  }, []);
}

export function AuthedLayout() {
  useServerEvents();
  const settings = useQuery({ queryKey: qk.settings, queryFn: api.settings });
  useSyncTheme(settings.data?.theme);
  useEffect(() => {
    void audio.restore();
  }, []);
  return <Outlet />;
}
