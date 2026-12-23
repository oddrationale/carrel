/**
 * Sending books from this browser: a list that goes on while you look at something else, one file after another. Each
 * ebook, and each M4B, is a book. Other audio files picked together are the parts of one audiobook.
 */
import { useSyncExternalStore } from 'react';
import { api, ApiError, errorMessage, qk, queryClient } from './api';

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
export function stopSending() {
  set(list.filter((s) => !isBusy(s)));
  now?.abort();
}
/** Someone else is signed in from now on. */
export function forgetSending() {
  set([]);
  now?.abort();
}

let now: XMLHttpRequest | undefined;

/** One file to the server. (fetch can't say how far it is.) `started` gets what can stop it. */
export function send(
  file: File,
  onProgress: (sent: number) => void,
  started: (x: XMLHttpRequest) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    started(x);
    x.open('POST', api.uploadUrl(file.name));
    x.withCredentials = true;
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => onProgress(e.loaded);
    const failed = () => reject(new ApiError(0, 'network', ''));
    x.onerror = failed;
    x.onabort = failed;
    x.onload = () => {
      let body: any;
      try {
        body = JSON.parse(x.responseText);
      } catch {
        /* not from Carrel */
      }
      if (x.status < 300 && body?.id) resolve(body.id as string);
      else
        reject(
          new ApiError(
            x.status,
            body?.error?.code ?? 'upload_failed',
            body?.error?.message ??
              (x.status === 413 ? 'That file is larger than this server accepts.' : ''),
          ),
        );
    };
    x.send(file);
  });
}

/** What went wrong, in the words of someone adding their own book. */
function why(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'duplicate') return 'You have this one already.';
    if (e.code === 'in_trash') return 'This one is in your trash. You can restore it there.';
  }
  return errorMessage(e);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function add(s: Sending): Promise<Partial<Sending>> {
  const total = s.files.reduce((n, f) => n + f.size, 0) || 1;
  let before = 0;
  const ids: string[] = [];
  for (const f of s.files) {
    ids.push(
      await send(
        f,
        (sent) => change(s.id, { fraction: Math.min(1, (before + sent) / total) }),
        (x) => (now = x),
      ),
    );
    before += f.size;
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
          ? `Added to ${book!.title}, which you have already.`
          : `Added ${book!.title}.`,
      };
    } catch (e) {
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
      change(s.id, { state: 'sending', fraction: 0 });
      change(s.id, await add(s).catch((e) => ({ state: 'failed' as const, text: why(e) })));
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
