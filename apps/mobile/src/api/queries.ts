import type { BooksQuery, PatchSettingsRequest, Settings } from '@carrel/client';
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
  return useQuery({ queryKey: [key, 'status'], queryFn: () => client.status(), staleTime: 60_000, retry: 0 });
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
  return useQuery({ queryKey: [key, 'books', query], queryFn: () => client.books(query), placeholderData: (prev) => prev });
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
