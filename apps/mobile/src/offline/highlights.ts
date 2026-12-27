import {
  isRefused,
  saveHighlight,
  type CarrelClient,
  type HighlightDraft,
  type HighlightLook,
  type SentHighlight,
} from '@carrel/client';

import { createMarks } from './marks';
import type { OwnDb } from './own-db';

export type HighlightAsks = Pick<CarrelClient, 'highlights' | 'putHighlight' | 'deleteHighlight'>;

/** `unsent`: what they changed, as the server gave it, and the change that was sent without an answer so far. */
type Kept = HighlightDraft & { unsent?: { from: HighlightDraft; sent?: SentHighlight } };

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
      put({ unsent, ...h }, note) {
        const { from, sent } = unsent!;
        return saveHighlight(from, lookOf(h), {
          at: Date.parse(h.changedAt),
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
      const { unsent: _, ...h }: Kept = seen;
      marks.edit(h.id, (here) => {
        // (With the version of a note that they haven't seen, theirs would take its place.)
        const sameNote = here && lookOf(here).note === lookOf(h).note;
        const version = sameNote ? here.version : (h.version ?? (here ? 1 : null));
        return { ...h, ...look, unsent: here?.unsent ?? { from: { ...h, version } } };
      });
    },
  });
}

const lookOf = (h: HighlightDraft): HighlightLook => ({
  color: h.color ?? 'yellow',
  note: h.note ?? null,
});
