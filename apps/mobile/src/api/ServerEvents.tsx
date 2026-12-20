import type { BookDetail, Job } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { openEventStream } from '@/lib/sse';
import { useSession } from '@/session/SessionProvider';
import { useSnackbar } from '@/ui/Snackbar';

import { isActiveJob } from './queries';

/**
 * Listens to the server's SSE stream (GET /events) while signed in and the app is in the
 * foreground. `job` events keep book pages' job cards live; when a narration finishes, fails or is
 * paused at its ceiling, the user hears about it in a snackbar. (Book pages also poll while a job
 * runs, in case the stream is down.)
 */
export function ServerEvents() {
  const { session, client } = useSession();
  const qc = useQueryClient();
  const snack = useSnackbar();
  const key = session?.serverUrl ?? 'signed-out';
  const lastSpending = useRef(0);
  const lastStatus = useRef(new Map<string, Job['status']>());
  const active = useForeground();

  useEffect(() => {
    if (!session || !active) return;
    const invalidate = (k: string, extra?: unknown) =>
      void qc.invalidateQueries({ queryKey: extra === undefined ? [key, k] : [key, k, extra] });

    const onJob = (job: Job) => {
      const prev = lastStatus.current.get(job.id);
      lastStatus.current.set(job.id, job.status);
      if (job.bookId) {
        qc.setQueryData<BookDetail>([key, 'book', job.bookId], (b) => {
          if (!b) return b;
          const others = b.jobs.filter((j) => j.id !== job.id);
          return { ...b, jobs: isActiveJob(job) ? [...others, job] : others };
        });
      }
      const now = Date.now();
      if (!isActiveJob(job) || now - lastSpending.current > 5000) {
        lastSpending.current = now;
        invalidate('spending');
      }
      if (job.kind !== 'narration' || prev === job.status) return;
      if (job.status === 'done') {
        if (job.bookId) invalidate('book', job.bookId);
        for (const k of ['library-home', 'books', 'audio']) invalidate(k);
        const title = job.bookId
          ? qc.getQueryData<BookDetail>([key, 'book', job.bookId])?.title
          : undefined;
        snack.show(
          title
            ? `The new audiobook of “${title}” is ready. Read-along ready.`
            : 'The new audiobook is ready. Read-along ready.',
          {
            action: job.bookId ? 'View' : undefined,
            onAction: job.bookId
              ? () => router.push({ pathname: '/book/[id]', params: { id: job.bookId! } })
              : undefined,
          },
        );
      } else if (job.status === 'failed') {
        if (job.bookId) invalidate('book', job.bookId);
        snack.show(`Couldn’t finish the audiobook. ${job.error ?? ''}`.trim());
      } else if (
        job.status === 'paused' &&
        (job.pauseReason === 'credits' || job.pauseReason === 'error')
      ) {
        if (job.bookId) invalidate('book', job.bookId);
        snack.show(
          job.pauseReason === 'credits'
            ? 'Making the audiobook paused: OpenRouter is out of credit. Nothing made so far is lost.'
            : 'Making the audiobook paused after a voice service error. Nothing made so far is lost.',
          {
            action: job.bookId ? 'Open' : undefined,
            onAction: job.bookId
              ? () => router.push({ pathname: '/book/[id]', params: { id: job.bookId! } })
              : undefined,
          },
        );
      } else if (job.status === 'paused' && job.pauseReason === 'ceiling') {
        if (job.bookId) invalidate('book', job.bookId);
        snack.show(
          'Making the audiobook paused at the ceiling you approved. Open the book to approve more or stop.',
          {
            action: job.bookId ? 'Open' : undefined,
            onAction: job.bookId
              ? () => router.push({ pathname: '/book/[id]', params: { id: job.bookId! } })
              : undefined,
          },
        );
      }
    };

    const stream = openEventStream(
      client.eventsUrl(),
      (type, data) => {
        if (type !== 'job') return;
        onJob(JSON.parse(data) as Job);
      },
      {
        // After a reconnect, catch up on anything missed.
        onOpen: () => {
          invalidate('book');
          invalidate('spending');
        },
      },
    );
    return () => stream.close();
  }, [session, active, client, qc, key, snack]);

  return null;
}

/** True while the app is in the foreground. */
function useForeground(): boolean {
  const [on, setOn] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setOn(s === 'active'));
    return () => sub.remove();
  }, []);
  return on;
}
