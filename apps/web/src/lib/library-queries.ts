import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import type { BookSort, BooksQuery } from '@carrel/shared';
import { api, qk, queryClient, routeApi } from './api';
import { readOwnPref } from './where-left';

const PAGE = 60;

export const libraryHomeOptions = queryOptions({
  queryKey: qk.home,
  queryFn: api.libraryHome,
});

export function libraryPagesOptions(
  /** Without one, a series comes in its own order */
  sort: BookSort | undefined,
  filters: Pick<
    BooksQuery,
    'whose' | 'sharedBy' | 'author' | 'series' | 'shelf' | 'has' | 'lacks' | 'audience'
  > = {},
) {
  const query = { sort, ...filters };
  return infiniteQueryOptions({
    queryKey: [...qk.books(query), 'pages'],
    queryFn: ({ pageParam }) => api.books({ ...query, limit: PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const got = pages.reduce((n, p) => n + p.items.length, 0);
      return last.items.length && got < last.total ? got : undefined;
    },
  });
}

/** Start the cold requests alongside /me. Attach them to the cache only after the guard succeeds. */
export function prepareLibraryHome(cold: boolean) {
  const sort = readOwnPref<BookSort>('library.sort', 'title');
  const pages = libraryPagesOptions(sort);
  let homeRequest = cold ? routeApi.libraryHome().catch(() => undefined) : undefined;
  let pageRequest = cold
    ? routeApi.books({ sort, limit: PAGE, offset: 0 }).catch(() => undefined)
    : undefined;
  return () => {
    void queryClient.prefetchQuery({
      ...libraryHomeOptions,
      queryFn: async () => {
        const pending = homeRequest;
        homeRequest = undefined;
        return (await pending) ?? api.libraryHome();
      },
    });
    void queryClient.prefetchInfiniteQuery({
      ...pages,
      queryFn: async (ctx) => {
        const pending = ctx.pageParam === 0 ? pageRequest : undefined;
        if (pending) pageRequest = undefined;
        return (await pending) ?? pages.queryFn!(ctx);
      },
    });
  };
}
