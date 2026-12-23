/** Saved places, read through the API before and after a check and compared. */
import type { BookDetail, Progress } from '@carrel/client';

/** Every edition's saved place (null: none), by edition id. */
export type Places = Map<string, Progress | null>;

export function placesOf(books: BookDetail[]): Places {
  return new Map(books.flatMap((b) => b.editions.map((e) => [e.id, e.progress ?? null] as const)));
}

export interface PlaceChange {
  editionId: string;
  /** undefined: the edition isn't there. */
  before: Progress | null | undefined;
  after: Progress | null | undefined;
}

/** `opened` are the changes in editions the check opened; `others` may be the owner reading. */
export function comparePlaces(
  before: Places,
  after: Places,
  openedIds: ReadonlySet<string>,
): { opened: PlaceChange[]; others: PlaceChange[] } {
  const opened: PlaceChange[] = [];
  const others: PlaceChange[] = [];
  for (const editionId of new Set([...before.keys(), ...after.keys(), ...openedIds])) {
    const change = { editionId, before: before.get(editionId), after: after.get(editionId) };
    if (openedIds.has(editionId)) {
      // A place that can't be read afterwards isn't proof of anything.
      if (change.after === undefined || stable(change.before) !== stable(change.after))
        opened.push(change);
    } else if (stable(change.before ?? null) !== stable(change.after ?? null)) others.push(change);
  }
  return { opened, others };
}

/** JSON with sorted keys, so that only real differences count. */
function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );
}

/** Without chapter names, which would say which book it is. */
export function formatChange({ editionId, before, after }: PlaceChange): string {
  const say = (p: Progress | null | undefined) =>
    p === undefined
      ? 'not there'
      : p === null
        ? 'no place'
        : `${(p.fraction * 100).toFixed(2)}% (${p.updatedAt}${p.device ? `, ${p.device}` : ''})`;
  return `${editionId.slice(0, 8)}: ${say(before)} → ${say(after)}`;
}
