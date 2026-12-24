import {
  ApiError,
  firstTimeZone,
  wasRefused,
  type BookLettersQuery,
  type BooksQuery,
  type BookSummary,
  type Job,
  type PatchSettingsRequest,
  type Settings,
} from '@carrel/client';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { queryKeyOf } from '@/lib/query-key';
import { useOfflineCovers } from '@/offline/hooks';
import { LEVEL_HEADERS } from '@/session/appVersion';
import { useSession } from '@/session/SessionProvider';

/**
 * TanStack Query hooks over @carrel/client. The cache is cleared when a sign-in ends (see app/_layout.tsx).
 */
function useKey() {
  return queryKeyOf(useSession().session);
}

export function useServerStatus() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'status'],
    queryFn: () => client.status(),
    staleTime: 60_000,
    retry: 0,
  });
}

export function useSettings() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'settings'], queryFn: () => client.settings() });
}

/** PATCH /settings with an optimistic update. */
export function useUpdateSettings() {
  const { client } = useSession();
  const key = useKey();
  const qc = useQueryClient();
  const invalidateStudy = useInvalidateStudy();
  return useMutation({
    mutationFn: (body: PatchSettingsRequest) => client.updateSettings(body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: [key, 'settings'] });
      const prev = qc.getQueryData<Settings>([key, 'settings']);
      if (prev) qc.setQueryData<Settings>([key, 'settings'], { ...prev, ...body } as Settings);
      return { prev };
    },
    onError: (_e, _b, ctx) => {
      if (ctx?.prev) qc.setQueryData([key, 'settings'], ctx.prev);
    },
    onSuccess: (data, body) => {
      qc.setQueryData([key, 'settings'], data);
      if (body.newCardsPerDay || body.timeZone) void invalidateStudy();
    },
  });
}

/** Someone's first device says in which time zone their study days are. After that only Settings changes it. */
export function useFirstTimeZone() {
  const { client } = useSession();
  const key = useKey();
  const qc = useQueryClient();
  const invalidateStudy = useInvalidateStudy();
  const settings = useSettings();
  const zone = firstTimeZone(settings.data);
  useEffect(() => {
    if (!zone) return;
    client.updateSettings({ deviceTimeZone: zone }).then(
      (data) => {
        qc.setQueryData([key, 'settings'], data);
        void invalidateStudy();
      },
      () => {
        // The next start tries again.
      },
    );
  }, [zone, client, key, qc]); // eslint-disable-line react-hooks/exhaustive-deps
}

export function useLibraryHome() {
  const { client, phone } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'library-home'],
    queryFn: async () => {
      const asked = phone.asking();
      return { ...(await client.libraryHome()), asked };
    },
  });
}

/**
 * What the library says about sharing. Nothing on servers from before level 7, which can't do it: then the app
 * doesn't offer it either.
 */
export function useSharing() {
  const home = useLibraryHome().data;
  return home?.ownCount === undefined
    ? undefined
    : { ownCount: home.ownCount, sharing: home.sharing ?? [] };
}

export function useBooks(query: BooksQuery) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'books', query],
    queryFn: () => client.books(query),
    placeholderData: (prev) => prev,
  });
}

export const BOOKS_PAGE_SIZE = 60;

export function useBookPages(
  query: BookLettersQuery,
  offsets: readonly number[],
  enabled: boolean,
) {
  const { client } = useSession();
  const key = useKey();
  return useQueries({
    queries: offsets.map((offset) => ({
      queryKey: [key, 'books', 'page', query, offset],
      queryFn: () => client.books({ ...query, limit: BOOKS_PAGE_SIZE, offset }),
      staleTime: 30_000,
      enabled,
    })),
  });
}

export function useBookLetters(query: BookLettersQuery, enabled: boolean) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'books', 'letters', query],
    queryFn: () => client.bookLetters(query),
    retry: (count, error) =>
      count < 1 && !(error instanceof ApiError && error.code === 'server_too_old'),
    staleTime: 30_000,
    enabled,
  });
}

const PAGE = 500;

/** Every book that matches, however many there are (fetched 500 at a time). */
export function useAllBooks(query: Omit<BooksQuery, 'limit' | 'offset'>, enabled = true) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'books', 'all', query],
    queryFn: async () => {
      const items: BookSummary[] = [];
      for (;;) {
        const page = await client.books({ ...query, limit: PAGE, offset: items.length });
        items.push(...page.items);
        if (!page.items.length || items.length >= page.total) return items;
      }
    },
    enabled,
    placeholderData: (prev) => prev,
  });
}

/** Whether this person runs the server. The server refuses folders, people and the like to everyone else. */
export function useRunsServer(): boolean {
  const { session } = useSession();
  return (session?.user.role ?? 'owner') === 'owner';
}

/** The watched folders, for whoever runs the server. */
export function useSources() {
  const { client } = useSession();
  const key = useKey();
  const enabled = useRunsServer();
  return useQuery({ queryKey: [key, 'sources'], queryFn: () => client.sources(), enabled });
}

/** Who has a library here, for whoever runs the server. Servers from before level 6 don't have it: null. */
export function usePeople(when = true) {
  const { client } = useSession();
  const key = useKey();
  const enabled = useRunsServer() && when;
  return useQuery({
    queryKey: [key, 'people'],
    queryFn: () =>
      client.people().catch((e: unknown) => {
        if (e instanceof ApiError && e.isNotFound) return null;
        throw e;
      }),
    enabled,
  });
}

/** This person, and whether someone made a sign-in link for them. */
export function useMe() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'me'], queryFn: () => client.me() });
}

export function useStudySummary() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'study-summary'], queryFn: () => client.studySummary() });
}

export function useDecks() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'decks'], queryFn: () => client.decks() });
}

/** Cover image source with the bearer header (falls back to the placeholder on 404), or from the phone. */
export function useCoverSource() {
  const { session } = useSession();
  const downloads = useOfflineCovers();
  return (coverUrl: string | undefined | null) => {
    if (!coverUrl || !session) return null;
    const here = downloads.coverAt(coverUrl);
    if (here) return { uri: here };
    if (session.ended) return null;
    const uri = /^https?:\/\//.test(coverUrl) ? coverUrl : `${session.serverUrl}${coverUrl}`;
    return { uri, headers: { ...LEVEL_HEADERS, Authorization: `Bearer ${session.token}` } };
  };
}

const stopNothing = () => {};

/**
 * The cover of a book in a list: a small one, which is kept on the phone for as long as the book is in the library.
 * Of other books, with an older server, and when the phone can't keep it, it is asked for each time.
 */
export function useListCover(book: Pick<BookSummary, 'id' | 'coverUrl'>) {
  const { catalog, covers } = useSession().phone;
  const { id, coverUrl } = book;
  const cover = useCoverSource();
  const asked = cover(coverUrl ? `${coverUrl}&size=sm` : null);
  const keeps = useSyncExternalStore(catalog.subscribe, () => covers.keeps({ id, coverUrl }));
  // (A downloaded book has its own.)
  const own = keeps && !!asked?.headers;
  const uri = useSyncExternalStore(
    useCallback(
      (listener) => (own ? covers.watch({ id, coverUrl }, listener) : stopNothing),
      [covers, own, id, coverUrl],
    ),
    () =>
      own && !covers.asksServer({ id, coverUrl }) ? (covers.uri({ id, coverUrl }) ?? '') : null,
  );
  if (uri === null) return { source: asked };
  return { source: uri ? { uri } : null, onFail: () => covers.failed({ id, coverUrl }) };
}

// ---------------------------------------------------------------------------
// Phase B: books, editions, search, study, sources
// ---------------------------------------------------------------------------

/** Query key helper for screens that invalidate by prefix. */
export function useQueryKey() {
  return useKey();
}

/** A job that is still going: queued or running. */
export function isActiveJob(j: Job) {
  return j.status === 'queued' || j.status === 'running';
}

export function useBook(id: string | undefined) {
  // (The phone of whoever asks: someone else can be signed in when the answer comes.)
  const { client, phone } = useSession();
  const key = useKey();
  // A book on the phone shows at once, also when the server never answers.
  const here = id ? phone.downloads.book(id) : undefined;
  return useQuery({
    queryKey: [key, 'book', id],
    queryFn: () => phone.book(client, id!),
    enabled: !!id,
    ...(here ? { initialData: here, initialDataUpdatedAt: 0 } : {}),
    // Live job progress comes over SSE (ServerEvents); poll as a fallback while one is running.
    refetchInterval: ({ state: { data, error } }) => {
      // (Until the server has said who sees it now.)
      if (data && !wasRefused(error) && phone.howSure.sure(data.id, [data]) !== 'now')
        return 10_000;
      return !error && data?.jobs.some((j) => j.status === 'running' || j.status === 'queued')
        ? 5000
        : false;
    },
  });
}

// ---------------------------------------------------------------------------
// Connections: access tokens for agents. Older servers answer 404.
// ---------------------------------------------------------------------------

export function useConnections() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'connections', 'info'],
    queryFn: () => client.connections(),
  });
}

export function useAccessTokens() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'connections', 'tokens'],
    queryFn: () => client.accessTokens(),
  });
}

/** Where this person is signed in, this phone first. */
export function useDevices() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'devices'], queryFn: () => client.devices() });
}

/** One's email address, and whether passwords are on. Servers from before level 4 don't have it. */
export function useSignInSettings() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'sign-in'],
    queryFn: () =>
      client.signInSettings().catch((e: unknown) => {
        if (e instanceof ApiError && e.isNotFound) return null;
        throw e;
      }),
  });
}

/** What agents changed with a token, newest first. */
export function useTokenActivity() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'connections', 'activity'],
    queryFn: () => client.tokenActivity(),
  });
}

export function useAlignment(
  audioEditionId: string | undefined,
  ebookEditionId: string | undefined,
) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'alignment', audioEditionId, ebookEditionId],
    queryFn: () => client.alignment(audioEditionId!, ebookEditionId),
    enabled: !!audioEditionId,
    staleTime: Infinity,
  });
}

export function useAudio(editionId: string | undefined) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'audio', editionId],
    queryFn: () => client.audio(editionId!),
    enabled: !!editionId,
    staleTime: 10 * 60_000,
  });
}

/** Where the server says to open it. */
export function useProgress(editionId: string | undefined) {
  const { client, phone } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'progress', editionId],
    queryFn: () => phone.lookUpPlace(client, editionId!),
    enabled: !!editionId,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** Search titles and text. `transcripts` also finds audiobook transcript lines (they carry `audioMs`). */
export function useSearch(q: string, bookId?: string, limit = 20, transcripts = false) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'search', q, bookId ?? null, limit, transcripts],
    queryFn: () =>
      client.search({ q, bookId, limit, ...(transcripts ? { transcripts: 'true' as const } : {}) }),
    enabled: q.trim().length > 0,
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });
}

export function useDerived(id: string | undefined, version?: number) {
  const { client, phone } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'derived', id, version ?? null],
    queryFn: () => phone.howSure.about(id!, () => client.derived(id!, version)),
    enabled: !!id,
    refetchInterval: ({ state: { data, error } }) =>
      data && !wasRefused(error) && phone.howSure.sure(data.bookId, [data]) !== 'now'
        ? 10_000
        : false,
  });
}

export function useTranscript(editionId: string | undefined, enabled = true) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'transcript', editionId],
    queryFn: () => client.transcript(editionId!),
    enabled: !!editionId && enabled,
    staleTime: 10 * 60_000,
  });
}

export function useAuthors(enabled = true) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'authors'], queryFn: () => client.authors(), enabled });
}

export function useTrash() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'trash'], queryFn: () => client.trash() });
}

export function useShelves(enabled = true) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'shelves'], queryFn: () => client.shelves(), enabled });
}

export function useDeck(id: string | undefined) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'deck', id], queryFn: () => client.deck(id!), enabled: !!id });
}

export function useStudyStats() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'study-stats'], queryFn: () => client.studyStats() });
}

export function useNeedsALook() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'needs-a-look'], queryFn: () => client.needsALook() });
}

/** Invalidate everything that depends on cards and reviews. */
export function useInvalidateStudy() {
  const qc = useQueryClient();
  const key = useKey();
  return () =>
    Promise.all(
      ['study-summary', 'study-stats', 'decks', 'deck', 'book'].map((k) =>
        qc.invalidateQueries({ queryKey: [key, k] }),
      ),
    );
}

/**
 * Invalidate the library lists (home, books, search, book pages). `by`: who changed something. The server can say so
 * many times in a row, while books are being added.
 */
export function useInvalidateLibrary(by: 'here' | 'server' = 'here') {
  const qc = useQueryClient();
  const key = useKey();
  const { phone } = useSession();
  return () => {
    // (Also the copy to look through without a connection.)
    if (by === 'here') phone.catalog.refreshNow();
    else phone.catalog.refresh();
    return Promise.all(
      [
        'library-home',
        'places',
        'books',
        'search',
        'book',
        'authors',
        'shelves',
        'views',
        'sources',
        'needs-a-look',
        'trash',
        'decks',
        'deck',
        'study-summary',
        'study-stats',
        'derived',
        'transcript',
        'alignment',
        'audio',
        'progress',
      ].map((k) => qc.invalidateQueries({ queryKey: [key, k] })),
    );
  };
}
