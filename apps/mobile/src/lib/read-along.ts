import type { BookDetail } from '@carrel/client';

/**
 * Whether this recording itself has its words matched to the text (of `ebookEditionId`, or of any ebook):
 * then read-along can go on where it is. Another recording's places don't compare with it.
 */
export function isSynced(book: BookDetail, audioEditionId: string, ebookEditionId?: string) {
  if (book.editions.find((e) => e.id === audioEditionId)?.narration) return true;
  return [...(book.readAlongs ?? []), ...(book.readAlong ? [book.readAlong] : [])].some(
    (r) =>
      r.audioEditionId === audioEditionId &&
      (!ebookEditionId || r.ebookEditionId === ebookEditionId),
  );
}
