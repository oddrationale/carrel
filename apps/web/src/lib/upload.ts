/**
 * Sending books from this browser: a list that goes on while you look at something else, one file after another. Each
 * ebook, and each M4B, is a book. Other audio files picked together are the parts of one audiobook.
 */
import { useSyncExternalStore } from 'react';
import { api, ApiError, errorMessage, qk, queryClient } from './api';
import { overHttp, sendFile } from './send-file';

const EBOOKS = ['.epub', '.pdf', '.kfx', '.azw', '.azw3', '.mobi'];
const PARTS = ['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac'];
export const BOOK_FILES = [...EBOOKS, '.m4b', ...PARTS];
const extOf = (name: string) => /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? '';

export interface Sending {
  id: number;
  name: string;
  files: File[];
  state: 'waiting' | 'sending' | 'adding' | 'job' | 'added' | 'failed';
  /** While it's sending: how far, 0 to 1 */
  fraction?: number;
  /** The connection is gone; it goes on by itself */
  offline?: boolean;
  /** Finished upload ids, in the same order as files, with gaps for files still to send */
  sent?: (string | undefined)[];
  /** It failed because the connection didn't come back, so trying again helps */
  again?: boolean;
  jobId?: string;
  bookId?: string;
  /** What to say about how it went */
  text?: string;
}

const byName = new Intl.Collator('en', { numeric: true });

/** What books these files are, and the names of those that are none. */
export function booksOf<T extends { name: string }>(files: T[]) {
  const books: { name: string; files: T[] }[] = [];
  const parts = files.filter((f) => PARTS.includes(extOf(f.name)));
  parts.sort((a, b) => byName.compare(a.name, b.name));
  for (const f of files)
    if (EBOOKS.includes(extOf(f.name)) || extOf(f.name) === '.m4b')
      books.push({ name: f.name, files: [f] });
  if (parts.length)
    books.push({
      name: parts.length === 1 ? parts[0].name : `${parts[0].name} and ${parts.length - 1} more`,
      files: parts,
    });
  return { books, others: files.filter((f) => !BOOK_FILES.includes(extOf(f.name))) };
}

let list: Sending[] = [];
let next = 1;
let running = false;
const listeners = new Set<() => void>();
const set = (l: Sending[]) => {
  list = l;
  for (const fn of listeners) fn();
};
const change = (id: number, s: Partial<Sending>) =>
  set(list.map((x) => (x.id === id ? { ...x, ...s } : x)));

export const useSending = () =>
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => list,
  );
const isBusy = (s: Sending) => ['waiting', 'sending', 'adding'].includes(s.state);

export function sendBooks(files: File[]): string[] {
  const { books, others } = booksOf(files);
  set([...list, ...books.map((b) => ({ ...b, id: next++, state: 'waiting' as const }))]);
  void run();
  return others.map((f) => f.name);
}
/** Forget the ones that are done. A job's item is done when the job is: `overJobs` says which are. */
export const clearSending = (overJobs: ReadonlySet<string> = new Set()) =>
  set(list.filter((s) => isBusy(s) || (s.state === 'job' && !overJobs.has(s.jobId!))));
/** Try one again that failed. It goes on from where it was. */
export function sendAgain(id: number) {
  if (!list.some((s) => s.id === id && s.state === 'failed')) return;
  change(id, { state: 'waiting', text: undefined, again: false, offline: false });
  void run();
}
export function stopSending() {
  set(list.filter((s) => !isBusy(s)));
  now?.abort();
}
/** Someone else is signed in from now on. */
export function forgetSending() {
  set([]);
  now?.abort();
}

let now: AbortController | undefined;

/** What went wrong, in the words of someone adding their own book. */
function why(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'duplicate') return 'You have this one already.';
    if (e.code === 'in_trash') return 'This one is in your trash. You can restore it there.';
  }
  return lostConnection(e) ? 'The connection didn’t come back.' : errorMessage(e);
}
const lostConnection = (e: unknown) =>
  e instanceof ApiError &&
  (e.status === 0 || e.status === 408 || (e.status !== 413 && e.code.startsWith('http_')));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function stillSent(id: string): Promise<boolean> {
  try {
    return (await overHttp.progress(id)).finished;
  } catch (e) {
    if (e instanceof ApiError && e.code === 'not_found') return false;
    throw e;
  }
}

async function add(s: Sending, signal: AbortSignal): Promise<Partial<Sending>> {
  const total = s.files.reduce((n, f) => n + f.size, 0) || 1;
  const sent = [...(s.sent ?? [])];
  for (const [i, id] of sent.entries()) {
    if (id && !(await stillSent(id))) sent[i] = undefined;
    if (signal.aborted) return {};
  }
  const ids: string[] = [];
  let before = 0;
  for (const [i, f] of s.files.entries()) {
    const id =
      sent[i] ??
      (await sendFile(
        f,
        ({ bytes, waiting }) =>
          change(s.id, { fraction: Math.min(1, (before + bytes) / total), offline: waiting }),
        signal,
      ));
    if (signal.aborted) return {};
    sent[i] = id;
    ids.push(id);
    before += f.size;
    change(s.id, { sent: [...sent], fraction: before / total });
  }
  for (;;) {
    change(s.id, { state: 'adding', text: undefined });
    try {
      const { book, job } = await api.addBook({ files: ids });
      if (job) return { state: 'job', jobId: job.id };
      return {
        state: 'added',
        bookId: book!.id,
        text: book!.joined
          ? `Added to ${book!.title}, which you have already.${book!.onlyYou ? ' Only you see the new file.' : ''}`
          : `Added ${book!.title}.`,
      };
    } catch (e) {
      // (It may have been added all the same, and asking twice could add it twice.)
      if (lostConnection(e))
        throw new ApiError(
          400,
          'unsure',
          'The connection was lost while this was being added. Look in your library in a moment, and send it again if it isn’t there.',
        );
      if (!(e instanceof ApiError && e.code === 'too_many_jobs')) throw e;
      change(s.id, { text: 'Waiting for the ones before it.' });
      await wait(15_000);
    }
  }
}

const warn = (e: BeforeUnloadEvent) => e.preventDefault();

async function run() {
  if (running) return;
  running = true;
  window.addEventListener('beforeunload', warn);
  try {
    for (;;) {
      const s = list.find((x) => x.state === 'waiting');
      if (!s) break;
      change(s.id, { state: 'sending', fraction: s.fraction ?? 0 });
      now = new AbortController();
      change(
        s.id,
        await add(s, now.signal).catch((e) => ({
          state: 'failed' as const,
          text: why(e),
          again: lostConnection(e),
        })),
      );
      void queryClient.invalidateQueries({ queryKey: ['library'] });
      void queryClient.invalidateQueries({ queryKey: qk.jobs });
      void queryClient.invalidateQueries({ queryKey: qk.needs });
    }
  } finally {
    running = false;
    now = undefined;
    window.removeEventListener('beforeunload', warn);
  }
}
