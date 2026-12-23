import type { BookSummary, Edition } from './schemas.js';

/** What the apps say about sharing, the same in both, and sharing many books at once. */

type SharedBook = Pick<BookSummary, 'shared' | 'sharedBy'>;
type SharedEdition = Pick<Edition, 'addedBy' | 'yours' | 'shared' | 'hidden' | 'hiddenByOwner'>;

/** "Shared by Ishmael", in lists. Nothing for a private book. */
export const sharedLine = (book: SharedBook): string | undefined =>
  book.sharedBy ? `Shared by ${book.sharedBy.name}` : book.shared ? 'Shared by you' : undefined;

/** Whose a file on a shared book is, and who sees it. Nothing for what came with the book. */
export function editionSharedLine(book: SharedBook, edition: SharedEdition): string | undefined {
  const by = edition.addedBy && `Added by ${edition.addedBy.name}`;
  if (edition.hidden) return [by, 'You hid this from others'].filter(Boolean).join(' · ');
  if (!edition.yours) return by;
  const who = !edition.shared
    ? 'Only you see it'
    : edition.hiddenByOwner
      ? `Hidden from others by ${book.sharedBy?.name ?? 'the book’s owner'}`
      : 'Everyone here sees it';
  return `You added this · ${who}`;
}

export type EditionSharing = 'share' | 'keep' | 'hide' | 'show';
/** What someone can do about who sees a file: their own on someone else's book, or someone else's on theirs. */
export function editionSharing(
  book: SharedBook,
  edition: SharedEdition,
): EditionSharing | undefined {
  if (edition.yours) return edition.shared ? 'keep' : 'share';
  if (edition.hidden) return 'show';
  if (edition.addedBy && !book.sharedBy) return 'hide';
  return undefined;
}
export const EDITION_SHARING: Record<EditionSharing, { label: string; done: string }> = {
  share: { label: 'Share with everyone here', done: 'Everyone here sees it now.' },
  keep: { label: 'Stop sharing', done: 'Only you see it now.' },
  hide: { label: 'Hide from everyone else', done: 'Hidden from everyone else.' },
  show: { label: 'Show to everyone again', done: 'Everyone here sees it again.' },
};

/**
 * What stopping means, always in the same words: whether someone added something is theirs to know. (It is also what
 * happens when a shared book is deleted for good, or goes into a book that isn't shared.)
 */
export const othersKeep = (books: number): string =>
  `What other people added to ${books === 1 ? 'it' : 'them'}, such as files, notes and cards, stays theirs, in ${books === 1 ? 'a book' : 'books'} of their own.`;

/** What to say before sharing books, or before stopping. One paragraph each. */
export function sharingWords(books: { title: string }[], share: boolean) {
  const one = books.length === 1;
  const it = one ? 'it' : 'them';
  const what = one ? `“${books[0]!.title}”` : `${books.length} books`;
  return share
    ? {
        title: `Share ${what}?`,
        text: [
          `Everyone on this server will see ${it} and can read, listen to and download ${it}.`,
          `Your notes, highlights, cards and reading ${one ? 'place' : 'places'} stay private.`,
          'You can stop sharing at any time.',
        ],
        button: 'Share',
        doing: 'Sharing',
        done: one ? `Everyone here sees ${what} now.` : `Everyone here sees these ${what} now.`,
      }
    : {
        title: `Stop sharing ${what}?`,
        text: [
          `Only you will see ${it}.`,
          `${othersKeep(books.length)} Sharing again doesn’t bring that back.`,
        ],
        button: 'Stop sharing',
        doing: 'Stopping',
        done: one ? `Only you see ${what} now.` : `Only you see these ${what} now.`,
      };
}

/** So many go in one request: few enough to say how far it is, and to stop in between. */
export const SHARE_AT_ONCE = 100;

export interface ManyShared {
  done: string[];
  /** As they were, or not known: doing them again is fine. */
  left: string[];
  /** What it stopped on */
  error?: unknown;
}

/**
 * Share many books, or stop sharing them, a hundred at a time. It ends early when `stopped` says so or when the
 * server can't be reached. Books that aren't there any more (`isGone`) don't hold up the others and aren't counted.
 */
export async function shareMany(
  bookIds: string[],
  {
    send,
    isGone,
    onProgress,
    stopped = () => false,
  }: {
    send: (bookIds: string[]) => Promise<{ failed: string[] }>;
    isGone: (error: unknown) => boolean;
    onProgress?: (done: number) => void;
    stopped?: () => boolean;
  },
): Promise<ManyShared> {
  const done: string[] = [];
  const left: string[] = [];
  const queue: string[][] = [];
  for (let i = 0; i < bookIds.length; i += SHARE_AT_ONCE)
    queue.push(bookIds.slice(i, i + SHARE_AT_ONCE));
  let error: unknown;
  while (queue.length && !stopped()) {
    const ids = queue[0]!;
    try {
      const failed = new Set((await send(ids)).failed);
      for (const id of ids) (failed.has(id) ? left : done).push(id);
      queue.shift();
    } catch (e) {
      if (!isGone(e)) {
        error = e;
        break;
      }
      // One of them is gone, and then nothing happened to any. One by one says which.
      queue.splice(0, 1, ...(ids.length > 1 ? ids.map((id) => [id]) : []));
    }
    onProgress?.(done.length + left.length);
  }
  return { done, left: [...left, ...queue.flat()], ...(error === undefined ? {} : { error }) };
}
