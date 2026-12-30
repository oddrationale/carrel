import type { BookDetail, Job, LibraryEvent } from '@carrel/client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { openEventStream } from '@/lib/sse';
import { queryKeyOf } from '@/lib/query-key';
import { LEVEL_HEADERS } from '@/session/appVersion';
import { useSession } from '@/session/SessionProvider';

import { isActiveJob, useFirstTimeZone, useInvalidateLibrary } from './queries';

/**
 * Listens to the server's SSE stream (GET /events) while signed in and the app is in the
 * foreground. `job` events keep book pages' job lines live, and `library` events refresh what an
 * agent or another device changed. (Book pages also poll while a job runs, in case the stream is down.)
 */
export function ServerEvents() {
  const { session, client, phone } = useSession();
  const qc = useQueryClient();
  const key = queryKeyOf(session);
  const invalidateLibrary = useInvalidateLibrary('server');
  const active = useForeground();
  useFirstTimeZone();

  useEffect(
    () =>
      phone.study.subscribe(() => {
        for (const k of ['study-summary', 'decks', 'deck'])
          void qc.invalidateQueries({ queryKey: [key, k] });
      }),
    [phone, qc, key],
  );

  useEffect(() => {
    if (!session || session.ended || !active) return;
    const invalidate = (k: string, extra?: unknown) =>
      void qc.invalidateQueries({ queryKey: extra === undefined ? [key, k] : [key, k, extra] });

    const onJob = (job: Job) => {
      if (job.bookId) {
        qc.setQueryData<BookDetail>([key, 'book', job.bookId], (b) => {
          if (!b) return b;
          const others = b.jobs.filter((j) => j.id !== job.id);
          return { ...b, jobs: isActiveJob(job) ? [...others, job] : others };
        });
      }
      if (!isActiveJob(job)) void invalidateLibrary();
    };

    // (Nothing was heard while the app was away.)
    phone.howSure.outdate();
    // What an agent (or another device) changed. Places saved here come back too; skip those.
    const onLibrary = ({ reason, bookId }: LibraryEvent) => {
      if (reason === 'progress') return;
      if (reason === 'bookmarks') return void phone.bookmarks.sync();
      if (reason === 'highlights') return void phone.highlights.sync();
      if (reason === 'cards_changed') void phone.study.sync();
      // A sign-in link was made for this person.
      if (reason === 'helped') return invalidate('me');
      phone.howSure.outdate(bookId);
      clearTimeout(timer);
      timer = setTimeout(() => {
        void invalidateLibrary();
        invalidate('connections');
      }, 500);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;

    const stream = openEventStream(
      client.eventsUrl(),
      (type, data) => {
        if (type === 'job') onJob(JSON.parse(data) as Job);
        if (type === 'library') onLibrary(JSON.parse(data) as LibraryEvent);
      },
      {
        headers: { ...LEVEL_HEADERS, ...client.authHeaders() },
        // Signed out from elsewhere: asking anything through the client brings the sign-in screen.
        onRefused: () => void client.me().catch(() => {}),
        // The library says so when the server can't be reached.
        onLost: (wasOpen) => {
          phone.howSure.outdate();
          if (wasOpen) phone.catalog.refreshNow();
        },
        // After a reconnect, catch up on anything missed.
        onOpen: () => {
          // The server is there again: what waits on the phone can go, and downloads go on.
          phone.howSure.outdate();
          phone.wake();
          invalidate('book');
          invalidate('derived');
          invalidate('places');
          invalidate('me');
          invalidate('new-app');
          // Pages that say the server can't be reached.
          void qc.refetchQueries({
            queryKey: [key],
            type: 'active',
            predicate: (q) => q.state.status === 'error' && q.state.fetchStatus === 'idle',
          });
        },
      },
    );
    return () => {
      clearTimeout(timer);
      stream.close();
    };
  }, [session, active, client, phone, qc, key]); // eslint-disable-line react-hooks/exhaustive-deps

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
