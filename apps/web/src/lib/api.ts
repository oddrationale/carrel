import {
  askOvertakenAgain,
  API_LEVEL,
  ApiError,
  createClient,
  createServerClock,
} from '@carrel/client';
import { QueryClient } from '@tanstack/react-query';
import { dated } from './how-sure';

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

/** Whether the server has a newer API than this page, which was loaded before an update. */
export const pageIsOld = (() => {
  let old = false;
  const listeners = new Set<() => void>();
  return {
    get: () => old,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    set: () => {
      if (old) return;
      old = true;
      for (const fn of listeners) fn();
    },
  };
})();

export const clock = createServerClock();

const sameOrigin = {
  baseUrl: '',
  credentials: 'include' as const,
  onTooOld: () => pageIsOld.set(),
  onServerTime: (time: number) => clock.heard(time),
  onServerLevel: (level: number) => {
    if (level > API_LEVEL) pageIsOld.set();
  },
};

/** Same-origin client; the httpOnly `carrel_session` cookie carries auth. */
export const api = dated(
  createClient({
    ...sameOrigin,
    onUnauthorized: () => onUnauthorized?.(),
  }),
);

/** The same, with something added to each request. */
export const apiWith = (init: () => RequestInit) =>
  createClient({
    ...sameOrigin,
    onUnauthorized: () => onUnauthorized?.(),
    fetch: (url, given) => fetch(url, { ...given, ...init() }),
  });

/** A route checking a session or warming data decides for itself what a failure means. */
export const routeApi = dated(createClient(sameOrigin));

export { ApiError };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      retry: (count, err) => {
        if (
          err instanceof ApiError &&
          (err.status === 401 || err.status === 404 || err.status === 400)
        )
          return false;
        return count < 2;
      },
    },
  },
});

askOvertakenAgain(queryClient);

/** Query keys in one place so invalidation stays honest. */
export const qk = {
  status: ['status'] as const,
  me: ['me'] as const,
  devices: ['devices'] as const,
  signIn: ['sign-in'] as const,
  people: ['people'] as const,
  home: ['library', 'home'] as const,
  books: (q: object) => ['library', 'books', q] as const,
  allBooks: ['library', 'books'] as const,
  book: (id: string) => ['library', 'book', id] as const,
  authors: ['library', 'authors'] as const,
  series: ['library', 'series'] as const,
  shelves: ['library', 'shelves'] as const,
  views: ['library', 'views'] as const,
  search: (q: string, scope: object = {}) => ['library', 'search', q, scope] as const,
  searchMore: (q: string, bookId: string) => ['library', 'search', q, bookId] as const,
  edition: (id: string) => ['edition', id] as const,
  toc: (id: string) => ['edition', id, 'toc'] as const,
  audio: (id: string) => ['edition', id, 'audio'] as const,
  progress: (id: string) => ['progress', id] as const,
  bookmarks: ['bookmarks'] as const,
  highlights: ['highlights'] as const,
  transcript: (id: string) => ['edition', id, 'transcript'] as const,
  derived: (id: string, version?: number) => ['library', 'derived', id, version ?? 0] as const,
  settings: ['settings'] as const,
  trash: ['library', 'trash'] as const,
  backups: ['backups'] as const,
  sources: ['sources'] as const,
  reports: ['reports'] as const,
  needs: ['needs-a-look'] as const,
  jobs: ['jobs'] as const,
  ownAgent: ['agent'] as const,
  chats: ['agent', 'chats'] as const,
  connections: ['connections'] as const,
  tokens: ['connections', 'tokens'] as const,
  tokenActivity: ['connections', 'activity'] as const,
  alignment: (audioEditionId: string, ebookEditionId?: string) =>
    ['edition', audioEditionId, 'alignment', ebookEditionId ?? ''] as const,
  studySummary: ['study', 'summary'] as const,
  studyStats: ['study', 'stats'] as const,
  decks: ['study', 'decks'] as const,
  deck: (id: string) => ['study', 'deck', id] as const,
};

export function invalidateStudy() {
  return queryClient.invalidateQueries({ queryKey: ['study'] });
}
export function invalidateLibrary() {
  return queryClient.invalidateQueries({ queryKey: ['library'] });
}

export function errorMessage(err: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (err instanceof ApiError) {
    if (err.status === 0) return 'Can’t reach the server. Check your connection and try again.';
    if (err.code === 'rate_limited') return 'Too many tries. Wait a minute and try again.';
    return err.message || fallback;
  }
  return fallback;
}
