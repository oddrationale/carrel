/**
 * The places books are found in: everything one can open, one's own library and the shared one, and the shelves
 * of each. With nobody else on the server and nothing shared there is only "Library".
 */
import type { LibrarySearch } from './library-search.js';
import type { LibraryHome, Shelf, ShelvesResponse } from './schemas.js';

export const LIBRARY_NAMES = {
  all: 'All books I can open',
  mine: 'My library',
  shared: 'Shared library',
} as const;

/** Whether there are two libraries to tell apart: someone else is here, or something is shared already. */
export const hasTwoLibraries = (
  home: Pick<LibraryHome, 'hasOtherPeople' | 'sharing'> | undefined,
  shelves: Pick<ShelvesResponse, 'shared'> | undefined,
): boolean => !!home?.hasOtherPeople || !!home?.sharing?.length || !!shelves?.shared?.length;

export type Place =
  | { kind: 'all' | 'mine' | 'shared' }
  /** A saved view, which has its own row */
  | { kind: 'view'; library: ShelfPlace }
  | { kind: 'shelf'; id: string; library: ShelfPlace };
type ShelfPlace = 'mine' | 'shared' | undefined;

/** Where a view is, among those places. */
export function placeOf(
  search: Pick<{ [K in keyof LibrarySearch]: unknown }, 'shelf' | 'whose' | 'view' | 'saved'>,
  shelves: { own: readonly Shelf[]; shared: readonly Shelf[] },
): Place {
  if (typeof search.saved === 'string')
    return {
      kind: 'view',
      library: search.whose === 'mine' || search.whose === 'shared' ? search.whose : undefined,
    };
  if (typeof search.shelf === 'string') {
    // (An address may have it in capitals. The server's ids have none.)
    const id = search.shelf.toLowerCase();
    const library = shelves.shared.some((s) => s.id === id)
      ? 'shared'
      : shelves.own.some((s) => s.id === id)
        ? 'mine'
        : undefined;
    return { kind: 'shelf', id, library };
  }
  if (!search.view && (search.whose === 'mine' || search.whose === 'shared'))
    return { kind: search.whose };
  return { kind: 'all' };
}

/** The library that a place belongs to, as its name. */
export function placeName(place: Place | undefined, two: boolean): string {
  if (!two) return 'Library';
  const library = place?.kind === 'shelf' || place?.kind === 'view' ? place.library : place?.kind;
  return LIBRARY_NAMES[library ?? 'all'];
}
