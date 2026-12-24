import type { UseQueryResult } from '@tanstack/react-query';

type ProgressRead = Pick<UseQueryResult, 'isFetchedAfterMount' | 'fetchStatus' | 'status'>;

/**
 * Where the reader is by its last message, to open it there again. While a PDF scrolls, `move` is newer than
 * the last `relocate`, and Android can end the page's process between the two.
 */
export function placeAfter<T>(before: T | null, message: { type: string; locator?: unknown }) {
  const tells = message.type === 'relocate' || message.type === 'move';
  return tells && message.locator ? (message.locator as T) : before;
}

/** Wait for this opening's lookup. Once a book opens, the WebView owns its reading position. */
export function readerPlaceState(open: boolean, linked: boolean, progress: ProgressRead) {
  if (open || linked) return 'ready';
  if (!progress.isFetchedAfterMount || progress.fetchStatus !== 'idle') return 'waiting';
  if (progress.status === 'error') return 'failed';
  return progress.status === 'success' ? 'ready' : 'waiting';
}
