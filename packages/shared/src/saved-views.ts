/** What both apps know about saved views: whether one is as it was saved, and whether it still finds anything. */
import { sameAsView } from './library-filters.js';
import { sameSeries, type LibrarySearch } from './library-search.js';
import { SavedView, type BookSort, type ViewFilters } from './schemas.js';

/** Those that can be read of what a device kept. */
export const knownViews = (kept: unknown): SavedView[] =>
  Array.isArray(kept)
    ? kept.flatMap((v) => {
        const view = SavedView.safeParse(v);
        return view.success ? [view.data] : [];
      })
    : [];

/** Whether it is looked at otherwise than it was saved: then it can be saved again. */
export const viewChanged = (search: LibrarySearch, view: SavedView, sort: BookSort): boolean =>
  !sameAsView(search, view) || (!!view.sort && view.sort !== sort);

/** Why a view finds nothing any more. Only of what is known: what is still being asked for is left out. */
export function goneFromView(
  { shelf, author, series, addedBy }: ViewFilters,
  known: {
    me: string | undefined;
    shelves?: readonly { id: string }[];
    authors?: readonly { id: string }[];
    series?: readonly { name: string }[];
    people?: readonly { id: string }[];
  },
): string | undefined {
  const isGone = (id: string | undefined, all: readonly { id: string }[] | undefined) =>
    !!id && !!all && !all.some((x) => x.id === id);
  if (isGone(shelf, known.shelves)) return 'This view’s shelf was deleted.';
  if (isGone(author, known.authors)) return 'This view’s author has no books now.';
  if (series && known.series && !known.series.some((s) => sameSeries(s.name, series)))
    return 'This view’s series has no books now.';
  if (addedBy !== known.me && isGone(addedBy, known.people))
    return 'This view’s person no longer shares books.';
  return undefined;
}
