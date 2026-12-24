import type { UseQueryResult } from '@tanstack/react-query';

type ProgressRead = Pick<UseQueryResult, 'isFetchedAfterMount' | 'fetchStatus' | 'status'>;

/** Wait for this opening's lookup. Once a book opens, the WebView owns its reading position. */
export function readerPlaceState(open: boolean, linked: boolean, progress: ProgressRead) {
  if (open || linked) return 'ready';
  if (!progress.isFetchedAfterMount || progress.fetchStatus !== 'idle') return 'waiting';
  if (progress.status === 'error') return 'failed';
  return progress.status === 'success' ? 'ready' : 'waiting';
}
