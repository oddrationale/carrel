import type { AlignmentSpan } from '@carrel/shared';

/**
 * The span spoken at `ms`, or in a stretch without one (an introduction) the next: where the text of a
 * read-along that keeps the audio where it is goes. Null past the last. Spans are sorted and don't overlap.
 */
export function spanFrom(spans: AlignmentSpan[], ms: number): number | null {
  const i = spans.findIndex((s) => s.endMs > ms);
  return i < 0 ? null : i;
}
