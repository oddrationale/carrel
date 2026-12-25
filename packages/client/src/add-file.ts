/**
 * Adding a file from this device to a book one sees, for the web app and the Android app: another format of it, or a
 * narration. It is chosen, sent, added and, if asked, shared. Cancelled at any moment, nothing is shared and nothing
 * stays: what the server was adding just then is taken out again.
 */
import type { BookDetail } from '@carrel/shared';
import type { HowSure } from './heard.js';
import { ApiError, type CarrelClient } from './index.js';
import { booksOf } from './send-books.js';
import type { Sent } from './send-file.js';
import { changeWhoSees, wasRefused } from './share-preview.js';

const NO_ANSWER = 'Can’t reach the server. Check your connection and try again.';
const MAYBE_ADDED = 'The server didn’t answer. The file may have been added.';
const FAILED = 'Something went wrong. Try again.';
const why = (e: unknown) =>
  !(e instanceof ApiError)
    ? FAILED
    : e.status === 0 || e.status === 408
      ? NO_ANSWER
      : e.code === 'duplicate'
        ? 'This file is already in this book.'
        : e.message || FAILED;

export interface AddingFile<F> {
  /** One ebook, or the parts of one audiobook. */
  files: F[];
  /** Others are to see it too. */
  share: boolean;
  /** While it's under way: how much was sent, 0 to 1. */
  fraction?: number;
  /** The connection is gone; it goes on by itself. */
  offline?: boolean;
  problem?: string;
}

export interface AddFileOptions<F> {
  book: BookDetail;
  client: Pick<CarrelClient, 'addEdition' | 'removeEdition'> & Parameters<typeof changeWhoSees>[0];
  /** Sends a file, and gives its upload id. */
  send: (file: F, onSent: (s: Sent) => void, signal: AbortSignal) => Promise<string>;
  change: HowSure['change'];
  say: (text: string) => void;
  /** The library can be different now. */
  changed: () => void;
  /** It was added: there is nothing more to ask. */
  close: () => void;
}

export function createFileAdder<F extends { name: string; size: number }>(
  options: () => AddFileOptions<F>,
) {
  let state: AddingFile<F> = { files: [], share: false };
  let stop: AbortController | undefined;
  const listeners = new Set<() => void>();
  const set = (s: AddingFile<F>) => {
    state = s;
    for (const fn of listeners) fn();
  };

  async function add() {
    const { files, share } = state;
    if (!files.length || stop) return;
    const { book, client, send, change, say, changed, close } = options();
    const { signal } = (stop = new AbortController());
    const at = (fraction: number, offline = false) =>
      !signal.aborted && set({ files, share, fraction, offline });
    const theirs = !!book.sharedBy;
    let id: string | undefined;
    let asked = false;
    let notShared: 'refused' | 'unknown' | undefined;
    at(0);
    try {
      const total = files.reduce((n, f) => n + f.size, 0) || 1;
      const uploads: { upload: string }[] = [];
      let before = 0;
      for (const f of files) {
        const upload = await send(
          f,
          (sent) => at(Math.min(1, (before + sent.bytes) / total), sent.waiting),
          signal,
        );
        if (signal.aborted) return;
        uploads.push({ upload });
        before += f.size;
      }
      at(1);
      asked = true;
      // (On one's own shared book it's said with the file; on someone else's, it is shared after.)
      ({ id } = await client.addEdition(book.id, {
        files: uploads,
        ...(share && book.shared && !theirs ? { share: true } : {}),
      }));
      const file = { type: 'file', id } as const;
      if (share && theirs && !signal.aborted)
        await change([book.id], () => changeWhoSees(client, file, 'share')).catch(
          (e) => (notShared = wasRefused(e) ? 'refused' : 'unknown'),
        );
    } catch (e) {
      // (Without an answer, it may have been added all the same.)
      const unsure = asked && (!wasRefused(e) || e.status === 408);
      if (unsure) changed();
      if (signal.aborted) return unsure && say(MAYBE_ADDED);
      stop = undefined;
      return set({ files, share, problem: why(e) });
    }
    const left =
      signal.aborted &&
      (await client.removeEdition(id).then(
        () => false,
        () => true,
      ));
    changed();
    if (signal.aborted)
      return left && say('The file was already added. You can delete it under Files.');
    close();
    say(
      notShared === 'refused'
        ? 'Added, but not shared. Only you can see it.'
        : notShared
          ? 'Added. Check the book’s page to see if it is shared.'
          : !theirs && !book.shared
            ? 'Added.'
            : share
              ? 'Added. Everyone can see it.'
              : 'Added. Only you can see it.',
    );
  }

  return {
    state: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    choose: (chosen: F[]) => {
      if (!chosen.length || stop) return;
      const { books, others } = booksOf(chosen);
      const problem = others.length
        ? `File type not supported: ${others[0]!.name}.`
        : books.length > 1
          ? 'Choose one ebook, or all files of one audiobook.'
          : undefined;
      // (A tick made for other files isn't for these.)
      const share = state.share && !state.files.length;
      set(problem ? { files: [], share, problem } : { files: books[0]!.files, share });
    },
    share: (share: boolean) => !stop && set({ ...state, share }),
    add,
    cancel: () => {
      stop?.abort();
      stop = undefined;
    },
  };
}
