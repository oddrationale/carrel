import type { BooksQuery, BookSummary, Job, PatchSettingsRequest, Settings } from '@carrel/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useSession } from '@/session/SessionProvider';

/**
 * TanStack Query hooks over @carrel/client. Keys start with the server URL so data from
 * different servers never mixes; the cache is cleared on sign-out (see app/_layout.tsx).
 */
function useKey() {
  const { session } = useSession();
  return session?.serverUrl ?? 'signed-out';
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
    onSuccess: (data) => qc.setQueryData([key, 'settings'], data),
  });
}

export function useLibraryHome() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'library-home'], queryFn: () => client.libraryHome() });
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

export function useSources() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'sources'], queryFn: () => client.sources() });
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

/** Cover image source with the bearer header (falls back to the placeholder on 404). */
export function useCoverSource() {
  const { session } = useSession();
  return (coverUrl: string | undefined | null) => {
    if (!coverUrl || !session) return null;
    const uri = /^https?:\/\//.test(coverUrl) ? coverUrl : `${session.serverUrl}${coverUrl}`;
    return { uri, headers: { Authorization: `Bearer ${session.token}` } };
  };
}

// ---------------------------------------------------------------------------
// Phase B: books, editions, search, study, sources
// ---------------------------------------------------------------------------

/** Query key helper for screens that invalidate by prefix. */
export function useQueryKey() {
  return useKey();
}

/** A job that is still going: queued, running or paused. */
export function isActiveJob(j: Job) {
  return j.status === 'queued' || j.status === 'running' || j.status === 'paused';
}

export function useBook(id: string | undefined) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'book', id],
    queryFn: () => client.book(id!),
    enabled: !!id,
    // Live job progress comes over SSE (ServerEvents); poll as a fallback while one is running.
    refetchInterval: (q) =>
      q.state.data?.jobs.some((j) => j.status === 'running' || j.status === 'queued')
        ? 5000
        : false,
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

/** What agents changed with a token, newest first. */
export function useTokenActivity() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'connections', 'activity'],
    queryFn: () => client.tokenActivity(),
  });
}

// ---------------------------------------------------------------------------
// The librarian. Everything under 'librarian' is refreshed when a reply ends.
// ---------------------------------------------------------------------------

export function useChats(q: string) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'librarian', 'chats', q],
    queryFn: () => client.chats(q ? { q } : {}),
    placeholderData: (prev) => prev,
    staleTime: 0,
  });
}

export function useLibrarianModels(enabled: boolean) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'librarian-models'],
    queryFn: () => client.librarianModels(),
    staleTime: 3600_000,
    enabled,
  });
}

export function useLibrarianMemory(enabled: boolean) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'librarian', 'memory'],
    queryFn: () => client.librarianMemory(),
    staleTime: 0,
    enabled,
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

export function useProgress(editionId: string | undefined) {
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'progress', editionId],
    queryFn: () => client.progress(editionId!),
    enabled: !!editionId,
    staleTime: 0,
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
  const { client } = useSession();
  const key = useKey();
  return useQuery({
    queryKey: [key, 'derived', id, version ?? null],
    queryFn: () => client.derived(id!, version),
    enabled: !!id,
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

export function useAuthors() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'authors'], queryFn: () => client.authors() });
}

export function useTrash() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'trash'], queryFn: () => client.trash() });
}

export function useShelves() {
  const { client } = useSession();
  const key = useKey();
  return useQuery({ queryKey: [key, 'shelves'], queryFn: () => client.shelves() });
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

/** Invalidate the library lists (home, books, search, book pages). */
export function useInvalidateLibrary() {
  const qc = useQueryClient();
  const key = useKey();
  return () =>
    Promise.all(
      [
        'library-home',
        'books',
        'search',
        'book',
        'authors',
        'shelves',
        'sources',
        'needs-a-look',
        'trash',
        'decks',
        'deck',
        'study-summary',
        'study-stats',
        'derived',
        'transcript',
        'audio',
        'progress',
      ].map((k) => qc.invalidateQueries({ queryKey: [key, k] })),
    );
}
