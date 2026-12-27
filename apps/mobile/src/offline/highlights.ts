import {
  isRefused,
  saveHighlight,
  type CarrelClient,
  type HighlightDraft,
  type HighlightLook,
  type PlaceHighlightRequest,
  type SentHighlight,
} from '@carrel/client';

import { createMarks } from './marks';
import type { OwnDb } from './own-db';

export type HighlightAsks = Pick<
  CarrelClient,
  'highlights' | 'putHighlight' | 'placeHighlight' | 'deleteHighlight'
>;
type Placed = Omit<PlaceHighlightRequest, 'userId'>;
export type FoundPlace = { id: string; place: Placed['place'] };

/**
 * `unsent`: what they changed, as the server gave it, and the change that was sent without an answer so far. `placed`:
 * where this phone found one that moved, until the server has it. `mine`: with that, when they changed it themselves.
 */
type Kept = HighlightDraft & {
  unsent?: { from: HighlightDraft; sent?: SentHighlight };
  placed?: Placed;
  mine?: string | null;
};

/** Someone's highlights. Notes from two devices are joined on the server, by the version that each had seen. */
export function createHighlights({
  person,
  newId,
  ...options
}: {
  own: OwnDb;
  person: string;
  now: () => number;
  isClosed: () => boolean;
  newId?: () => string;
}) {
  const marks = createMarks<Kept, HighlightAsks>({
    ...options,
    table: 'highlights',
    there: (client, check) => ({
      async put({ unsent, placed, mine, ...h }, note) {
        const { from, sent } = unsent!;
        const saved = await saveHighlight(from, lookOf(h), {
          at: Date.parse(mine ?? h.changedAt),
          newId,
          sent: sent ?? null,
          // (An answer needs no writing down: it comes in the place of all this.)
          keep: (change) => {
            if (change) note({ unsent: { from, sent: change } });
          },
          put: (id, body) => {
            check();
            return client.putHighlight(id, { ...body, userId: person });
          },
        }).catch((error: unknown) => {
          // It wasn't saved, so it needn't be repeated. (Without the book it may have been, before that went.)
          if (isRefused(error) && (error as { status: number }).status !== 404)
            note({ unsent: { from } });
          throw error;
        });
        if (!placed) return saved;
        check();
        return client
          .placeHighlight(h.id, { ...placed, userId: person })
          .catch((error: { code?: unknown }) => {
            // It moved again, or the server is an older one. The next time the book is opened, it is looked for again.
            if (error.code === 'server_too_old' || (isRefused(error) && error.code !== 'deleted'))
              return saved;
            throw error;
          });
      },
      remove: (id) => client.deleteHighlight(id, person),
      async all(tag) {
        const told = await client.highlights(tag);
        return told && { tag: told.tag, marks: told.highlights };
      },
    }),
  });
  return Object.assign(marks, {
    /** `seen`: as it was when they changed it. Since then it may have been sent, or changed elsewhere. */
    save(seen: HighlightDraft, look: HighlightLook) {
      const { unsent: _, placed: _p, mine: _m, ...h }: Kept = seen;
      marks.edit(h.id, (here) => {
        // (With the version of a note that they haven't seen, theirs would take its place.)
        const sameNote = here && lookOf(here).note === lookOf(h).note;
        const version = sameNote ? here.version : (h.version ?? (here ? 1 : null));
        const unsent = here?.unsent ?? { from: { ...h, version } };
        // (Its place can have been found since they opened it.)
        return { ...(here ?? h), ...look, version: h.version, unsent, mine: undefined };
      });
    },
    /** What the reader says of those that moved to this ebook. Sent as a change that changes nothing else. */
    found(editionId: string, found: FoundPlace[]) {
      for (const { id, place: at } of found) {
        const h = marks.all.find((x) => x.id === id && x.editionId === editionId);
        if (h?.moved !== 'unchecked') continue;
        const place = at && { ...at, label: at.label.slice(0, 500) }; // the most the server takes
        const next: Kept = {
          ...h,
          ...place,
          moved: place ? undefined : 'not_found',
          unsent: h.unsent ?? { from: h },
          placed: { editionId, place },
          mine: h.unsent ? h.changedAt : null,
        };
        marks.edit(id, () => next);
      }
    },
  });
}

const lookOf = (h: HighlightDraft): HighlightLook => ({
  color: h.color ?? 'yellow',
  note: h.note ?? null,
});
