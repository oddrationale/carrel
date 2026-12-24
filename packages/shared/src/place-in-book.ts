import type { BookProgressSummary, Edition } from './schemas.js';

/** From here on a book counts as finished. */
const FINISHED = 0.995;
export const finishedAt = (fraction: number): boolean => fraction >= FINISHED;

/**
 * Whether a loaded edition is part of the book for whoever loaded it, as `partOfBook` in the server's access.ts says
 * of those they see. The one they see and isn't is another person's file that they hid as the book's owner. A file of
 * their own that they keep from others is theirs like any other.
 */
export const inViewersBook = (e: Pick<Edition, 'hidden' | 'addedBy'>): boolean =>
  !(e.hidden && e.addedBy);

/**
 * Of a book's loaded editions, all that whoever loaded it sees: those in which a place is a place in the book. As
 * `countsAsBook` in the server's books.ts: not excerpts, adaptations and companions, unless there is nothing else.
 */
export function editionsThatCount<T extends Pick<Edition, 'hidden' | 'addedBy' | 'extent'>>(
  editions: readonly T[],
): T[] {
  const open = editions.filter(inViewersBook);
  const full = open.filter((e) => !e.extent || e.extent === 'full');
  return full.length ? full : open;
}

/** Where someone was last in a book, and whether they have finished it in any of its editions. */
export type PlaceInBook = BookProgressSummary & { finished: boolean };

/** The same from its editions, with the places in them: what the server's lists say of the book. */
export function placeInBook(
  editions: readonly Pick<Edition, 'hidden' | 'addedBy' | 'extent' | 'kind' | 'progress'>[],
): PlaceInBook | null {
  let last: PlaceInBook | null = null;
  let finished = false;
  for (const { kind, progress } of editionsThatCount(editions)) {
    if (!progress) continue;
    const { fraction, label, updatedAt } = progress;
    finished ||= finishedAt(fraction);
    if (!last || Date.parse(last.updatedAt) < Date.parse(updatedAt))
      last = { kind, fraction, label, updatedAt, finished };
  }
  return last && { ...last, finished };
}
