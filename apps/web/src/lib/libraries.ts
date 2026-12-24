/**
 * The places books are found in: everything one can open, one's own library and the shared one, and the shelves
 * of each. With nobody else on the server and nothing shared there is only "Library".
 */
import { useQuery } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import type { LibraryHome, Shelf, ShelvesResponse } from '@carrel/shared';
import { api, qk } from './api';
import { libraryHomeOptions } from './library-queries';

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

export function useLibraries() {
  const home = useQuery(libraryHomeOptions).data;
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves }).data;
  return {
    two: hasTwoLibraries(home, shelves),
    own: shelves?.items ?? [],
    shared: shelves?.shared ?? [],
    ownCount: home?.ownCount,
    sharedCount: home?.sharing?.reduce((n, p) => n + p.bookCount, 0),
  };
}

export type Place =
  | { kind: 'all' | 'mine' | 'shared' }
  /** A saved view, which has its own row */
  | { kind: 'view'; library: 'mine' | 'shared' | undefined }
  | { kind: 'shelf'; id: string; library: 'mine' | 'shared' | undefined };

/** Where an address is, among those places. Nothing for a page outside the library. */
export function placeAt(
  pathname: string,
  search: { shelf?: unknown; whose?: unknown; view?: unknown; saved?: unknown },
  shelves: { own: Shelf[]; shared: Shelf[] },
): Place | undefined {
  // (A book is in the library, whichever one it was opened from.)
  if (pathname.startsWith('/books/')) return { kind: 'all' };
  if (pathname !== '/') return undefined;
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

export function usePlace(shelves: { own: Shelf[]; shared: Shelf[] }): Place | undefined {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });
  return placeAt(pathname, search, shelves);
}

/** The library that a place belongs to, as its name. */
export function placeName(place: Place | undefined, two: boolean): string {
  if (!two) return 'Library';
  const library = place?.kind === 'shelf' || place?.kind === 'view' ? place.library : place?.kind;
  return LIBRARY_NAMES[library ?? 'all'];
}

/** Shelves under the library they're in, where there are two to tell apart. */
export function byLibrary(shelves: Shelf[], two: boolean): { title?: string; shelves: Shelf[] }[] {
  if (!two) return [{ shelves }];
  return (['mine', 'shared'] as const)
    .map((whose) => ({
      title: LIBRARY_NAMES[whose],
      shelves: shelves.filter((s) => !!s.shared === (whose === 'shared')),
    }))
    .filter((group) => group.shelves.length);
}
