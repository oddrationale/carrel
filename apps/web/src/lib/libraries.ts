/** The libraries and their shelves (packages/shared/src/libraries.ts), as this page knows them. */
import { useQuery } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { hasTwoLibraries, LIBRARY_NAMES, placeOf, type Place, type Shelf } from '@carrel/shared';
import { api, qk } from './api';
import { libraryHomeOptions } from './library-queries';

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

/** Where an address is, among those places. Nothing for a page outside the library. */
export function placeAt(
  pathname: string,
  search: { shelf?: unknown; whose?: unknown; view?: unknown; saved?: unknown },
  shelves: { own: Shelf[]; shared: Shelf[] },
): Place | undefined {
  // (A book is in the library, whichever one it was opened from.)
  if (pathname.startsWith('/books/')) return { kind: 'all' };
  return pathname === '/' ? placeOf(search, shelves) : undefined;
}

export function usePlace(shelves: { own: Shelf[]; shared: Shelf[] }): Place | undefined {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });
  return placeAt(pathname, search, shelves);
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
