import type { BookSummary } from '@carrel/client';

/** One book in the server's answers to a list, whatever the list looks like. The same object when it isn't in it. */
export function inLists<T>(data: T, bookId: string, by: (book: BookSummary) => BookSummary): T {
  if (Array.isArray(data)) {
    const next = data.map((x: unknown) => inLists(x, bookId, by));
    return next.some((x, i) => x !== data[i]) ? (next as T) : data;
  }
  if (!data || typeof data !== 'object' || data instanceof Set || data instanceof Map) return data;
  const it = data as Partial<BookSummary>;
  if (it.id === bookId && 'hasEbook' in it) return by(it as BookSummary) as T;
  let next: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(data)) {
    const changed = inLists(value as unknown, bookId, by);
    if (changed !== value) (next ??= { ...data } as Record<string, unknown>)[key] = changed;
  }
  return (next as T) ?? data;
}
