import type { Bookmark, CarrelClient } from '@carrel/client';

import { createMarks } from './marks';
import type { OwnDb } from './own-db';
import { askOnce, audioPlace, inTimesOf, type AudioPlace } from './timeline';

export type BookmarkAsks = Pick<
  CarrelClient,
  'bookmarks' | 'putBookmark' | 'deleteBookmark' | 'audio'
>;

/**
 * Someone's bookmarks. Their id and `changedAt` make the same one count once.
 *
 * In an audiobook on the phone they have the time in the file too (timeline.ts): a chapter can get new audio on the
 * server while the older copy still plays. The server's own times of that moment turn one into the other.
 */
export function createBookmarks({
  person,
  isHere,
  ...options
}: {
  own: OwnDb;
  person: string;
  now: () => number;
  isClosed: () => boolean;
  /** Whether this edition is on the phone. */
  isHere: (editionId: string) => boolean;
}) {
  const marks = createMarks<Bookmark, BookmarkAsks>({
    ...options,
    table: 'bookmarks',
    there(client, check) {
      const audioOf = askOnce((editionId) => client.audio(editionId));
      return {
        async put({ id, ...bookmark }) {
          const { inFile }: AudioPlace = bookmark.locator;
          const there = inFile ? inTimesOf(await audioOf(bookmark.editionId), bookmark) : bookmark;
          check();
          return client.putBookmark(id, { ...there, userId: person });
        },
        remove: (id) => client.deleteBookmark(id, person),
        async all(tag) {
          const told = await client.bookmarks(tag);
          if (!told) return null;
          const list: Bookmark[] = [];
          for (const b of told.bookmarks) {
            const { audioMs } = b.locator;
            const audio =
              audioMs !== undefined && isHere(b.editionId) && (await audioOf(b.editionId));
            const place = audio && audioPlace(b.editionId, audio.tracks, audioMs!);
            list.push(place ? { ...b, locator: { ...b.locator, ...place } } : b);
          }
          return { tag: told.tag, marks: list };
        },
      };
    },
  });
  return Object.assign(marks, {
    save: (bookmark: Omit<Bookmark, 'changedAt'>) => marks.edit(bookmark.id, () => bookmark),
  });
}
