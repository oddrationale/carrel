/**
 * Who sees something, in what an app has kept of a book: put right as soon as the server answers a change, and not
 * only when the book is next loaded. The connection can go before that.
 */
import type { BookDetail, BookSummary, Edition } from '@carrel/shared';
import { ApiError } from './index.js';
import type { OneShared } from './share-preview.js';

/** What of a file, a summary or notes says who sees it. */
export type Audience = Pick<Edition, 'shared' | 'hidden' | 'hiddenByOwner'>;

/**
 * On a file, a summary or notes: a change of who sees it was sent, and it isn't known whether it was done. The other
 * fields are still from before. The server's next answer comes without this.
 */
export interface MaybeUnsure {
  audienceUnsure?: true;
}
export const isUnsure = (of: object): boolean => !!(of as MaybeUnsure).audienceUnsure;

/** `unsure`: a change is on its way, or its answer never came. `asBefore`: it was refused, so nothing changed. */
export type AudienceNow = Audience | 'unsure' | 'asBefore';

export function withAudience<T extends object>(of: T, now: AudienceNow): T {
  if (now === 'asBefore' && !isUnsure(of)) return of;
  const { audienceUnsure: _, ...known } = of as T & MaybeUnsure;
  if (now === 'unsure') return { ...known, audienceUnsure: true } as unknown as T;
  if (now === 'asBefore') return known as unknown as T;
  const { shared, hidden, hiddenByOwner } = now;
  return { ...known, shared, hidden, hiddenByOwner } as unknown as T;
}

/** The same book, with who sees one thing of it. */
export function bookWithAudience(
  book: BookDetail,
  { type, id }: OneShared,
  now: AudienceNow,
): BookDetail {
  const put = <T extends { id: string }>(all: T[]) =>
    all.map((x) => (x.id === id ? withAudience(x, now) : x));
  if (type === 'item')
    return {
      ...book,
      ...(book.derived ? { derived: put(book.derived) } : {}),
      ...(book.sharedDerived ? { sharedDerived: put(book.sharedDerived) } : {}),
    };
  const editions = put(book.editions);
  return withOnlyYou({ ...book, editions }, editions);
}

/** In lists: the book with how many of its files only this person sees. (By what is known: never too many.) */
export function withOnlyYou<T extends BookSummary>(book: T, editions: readonly Edition[]): T {
  const { onlyYou: _, ...rest } = book;
  const n =
    book.shared && !book.sharedBy
      ? editions.filter((e) => e.hidden && !e.addedBy && !isUnsure(e)).length
      : 0;
  return { ...rest, ...(n ? { onlyYou: n } : {}) } as T;
}

/**
 * Whether Carrel itself refused it, so nothing was changed. After anything else, like no answer or one from something
 * in between, it can have been done.
 */
export const wasRefused = (e: unknown): boolean =>
  e instanceof ApiError && e.status >= 400 && e.status < 500 && e.code !== `http_${e.status}`;
