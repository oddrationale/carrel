import { queryOptions, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { BookSort } from '@carrel/shared';
import { libraryRoute } from '../router';
import { api, qk } from './api';
import { useOwnPref } from './where-left';

export const viewsOptions = queryOptions({
  queryKey: qk.views,
  queryFn: api.views,
});

/**
 * The order books are listed in. In a saved view it is the view's own, however one got there, or the one chosen
 * since, which is then part of the address. Elsewhere it is the one chosen last, which a view leaves as it was.
 */
export function useListSort() {
  const search = libraryRoute.useSearch();
  const navigate = useNavigate({ from: '/' });
  const views = useQuery({ ...viewsOptions, enabled: !!search.saved });
  const [own, setOwn] = useOwnPref<BookSort>('library.sort', 'title');
  if (!search.saved) return { sort: own, setSort: setOwn, ready: true };
  const view = views.data?.items.find((v) => v.id === search.saved);
  return {
    sort: search.sort ?? view?.sort ?? own,
    setSort: (sort: BookSort) =>
      void navigate({ search: (s) => ({ ...s, sort }), replace: true, resetScroll: false }),
    /** Whether the order is known, so that the books aren't first asked for in another one */
    ready: !!search.sort || !views.isPending,
  };
}
