/**
 * Sending books from this device, for the web app and the Android app: a list that goes on while one looks at something
 * else, one file after another. Each ebook, and each M4B, is a book. Other audio files chosen together are the parts of
 * one audiobook.
 */
import { ApiError, type CarrelClient } from './index.js';
import type { Sent } from './send-file.js';

const EBOOKS = ['.epub', '.pdf', '.kfx', '.azw', '.azw3', '.mobi'];
const PARTS = ['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.flac'];
export const BOOK_FILES = [...EBOOKS, '.m4b', ...PARTS];
const extOf = (name: string) => /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? '';

export interface Sending<F> {
  id: number;
  name: string;
  files: F[];
  /** `chosen`: nothing is sent until they say so. `job`: the server goes on by itself. */
  state: 'chosen' | 'waiting' | 'sending' | 'adding' | 'job' | 'added' | 'failed';
  /** While it's sending: how far, 0 to 1 */
  fraction?: number;
  /** The connection is gone; it goes on by itself */
  offline?: boolean;
  /** Finished upload ids, in the same order as files, with gaps for files still to send */
  sent?: (string | undefined)[];
  /** It failed because of the connection or the sign-in, so trying again helps */
  again?: boolean;
  bookId?: string;
  /** What to say about how it went */
  text?: string;
}

const byName = new Intl.Collator('en', { numeric: true });

/** What books these files are, and those that are none. */
export function booksOf<T extends { name: string }>(files: T[]) {
  const books: { name: string; files: T[] }[] = [];
  const parts = files.filter((f) => PARTS.includes(extOf(f.name)));
  parts.sort((a, b) => byName.compare(a.name, b.name));
  for (const f of files)
    if (EBOOKS.includes(extOf(f.name)) || extOf(f.name) === '.m4b')
      books.push({ name: f.name, files: [f] });
  if (parts.length)
    books.push({
      name: parts.length === 1 ? parts[0]!.name : `${parts[0]!.name} and ${parts.length - 1} more`,
      files: parts,
    });
  return { books, others: files.filter((f) => !BOOK_FILES.includes(extOf(f.name))) };
}

const isBusy = (s: Sending<unknown>) => ['waiting', 'sending', 'adding'].includes(s.state);

/** What to say about one, in the same words everywhere. */
export function sendingText(s: Sending<unknown>): string {
  if (s.state === 'chosen') return '';
  if (s.state === 'waiting') return 'Waiting';
  if (s.state === 'sending')
    return `${s.offline ? 'Waiting for connection' : 'Uploading'} · ${Math.floor((s.fraction ?? 0) * 100)}%`;
  if (s.state === 'failed') return s.text ?? 'Can’t add this book.';
  return s.text ?? (s.state === 'added' ? 'Added.' : 'Adding…');
}

/** What went wrong, in the words of someone adding their own book. */
function why(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Something went wrong. Try again.';
  if (e.code === 'duplicate') return 'This book is already in your library.';
  if (e.code === 'in_trash') return 'This book is in the trash. You can restore it there.';
  return lostConnection(e) ? 'Connection lost. Try again.' : e.message;
}
const lostConnection = (e: unknown) =>
  e instanceof ApiError && (e.status === 0 || e.status === 408);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ASK_AFTER_MS = 3_000;

export type BookSender<F extends { name: string; size: number }> = ReturnType<
  typeof createBookSender<F>
>;

export function createBookSender<F extends { name: string; size: number }>({
  api,
  send,
  changed,
}: {
  /** Asked for each request: they can have signed in again meanwhile. */
  api: () => Pick<CarrelClient, 'addBook' | 'jobs' | 'uploadProgress'>;
  /** Sends a file, and gives its upload id. */
  send: (file: F, onSent: (s: Sent) => void, signal: AbortSignal) => Promise<string>;
  /** The library, or the server's jobs, can be different now. */
  changed: () => void;
}) {
  let list: Sending<F>[] = [];
  let next = 1;
  let running = false;
  let now: AbortController | undefined;
  const listeners = new Set<() => void>();
  const set = (l: Sending<F>[]) => {
    list = l;
    for (const fn of listeners) fn();
  };
  const change = (id: number, s: Partial<Sending<F>>) =>
    set(list.map((x) => (x.id === id ? { ...x, ...s } : x)));

  async function stillSent(id: string): Promise<boolean> {
    try {
      return (await api().uploadProgress(id)).finished;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not_found') return false;
      throw e;
    }
  }

  async function add(s: Sending<F>, signal: AbortSignal): Promise<Partial<Sending<F>>> {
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
        (await send(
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
        const { book, job } = await api().addBook({ files: ids });
        if (job) {
          void follow(s.id, job.id);
          return { state: 'job' };
        }
        return {
          state: 'added',
          bookId: book!.id,
          text: book!.joined
            ? `Added to your book ${book!.title}.${book!.onlyYou ? ' Only you can see the new file.' : ''}`
            : `Added ${book!.title}.`,
        };
      } catch (e) {
        // (It may have been added all the same, and asking twice could add it twice.)
        if (lostConnection(e))
          throw new ApiError(
            400,
            'unsure',
            'Connection lost. Check if the book is in your library before you try again.',
          );
        if (!(e instanceof ApiError && e.code === 'too_many_jobs')) throw e;
        change(s.id, { text: 'Waiting' });
        await wait(15_000);
        if (signal.aborted) return {};
      }
    }
  }

  /** How the server's work on one goes, until it's over or off the list. */
  async function follow(id: number, jobId: string) {
    for (;;) {
      await wait(ASK_AFTER_MS);
      if (!list.some((s) => s.id === id)) return;
      const job = await api()
        .jobs()
        .then(
          (jobs) => jobs.items.find((j) => j.id === jobId),
          () => undefined,
        );
      if (!job || job.status === 'queued' || job.status === 'running') continue;
      if (job.status === 'done') change(id, { state: 'added', bookId: job.bookId });
      else change(id, { state: 'failed', text: job.error });
      return changed();
    }
  }

  async function run() {
    if (running) return;
    running = true;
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
            again: lostConnection(e) || (e instanceof ApiError && e.isUnauthorized),
          })),
        );
        changed();
      }
    } finally {
      running = false;
      now = undefined;
    }
  }

  const keep = (which: (s: Sending<F>) => boolean) => set(list.filter(which));
  return {
    list: () => list,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    /** Whether something still needs this app. */
    busy: () => list.some(isBusy),
    /** Puts them on the list. Nothing is sent before `start`. */
    choose: (files: F[]) => {
      const { books, others } = booksOf(files);
      set([
        ...list,
        ...books.map((b) => ({ ...b, id: next++, state: 'chosen' as const })),
        ...others.map(({ name }) => ({
          id: next++,
          name,
          files: [],
          state: 'failed' as const,
          text: 'File type not supported.',
        })),
      ]);
    },
    start: () => {
      set(list.map((s) => (s.state === 'chosen' ? { ...s, state: 'waiting' } : s)));
      void run();
    },
    /** Try one again that failed. It goes on from where it was. */
    again: (id: number) => {
      if (!list.some((s) => s.id === id && s.again)) return;
      change(id, { state: 'waiting', text: undefined, again: false, offline: false });
      void run();
    },
    /** Not the ones that were only chosen. */
    unchoose: () => keep((s) => s.state !== 'chosen'),
    stop: () => {
      keep((s) => !isBusy(s));
      now?.abort();
    },
    /** Forget the ones that are done. */
    clear: () => keep((s) => s.state !== 'added' && s.state !== 'failed'),
    /** Someone else is signed in from now on. */
    forget: () => {
      set([]);
      now?.abort();
    },
  };
}
