import type { Bookmark, Locator } from '@carrel/client';

import { percent } from './format';

/** Where the reader or the player is, as far as a bookmark needs it. `page`: in a PDF. */
export interface PlaceOnPage {
  locator: Omit<Locator, 'editionId'>;
  fraction: number;
  chapterLabel: string;
  page?: number;
}

/** A new bookmark on the page that they see named: in a PDF it needn't be the one at the top of the screen. */
export function newBookmark(
  editionId: string,
  { locator, fraction, chapterLabel, page }: PlaceOnPage,
  id: string,
  now: number,
): Omit<Bookmark, 'changedAt'> {
  const elsewhere = page && new URLSearchParams(locator.href?.slice(1)).get('page') !== `${page}`;
  return {
    id,
    editionId,
    locator: { ...locator, ...(elsewhere ? { href: `#page=${page}` } : {}), editionId },
    fraction,
    label: (page ? `Page ${page}` : chapterLabel).slice(0, 500), // the most the server takes
    name: null,
    createdAt: new Date(now).toISOString(),
  };
}

/** The label and the percentage. A PDF's label is its page, which says enough. */
export const whereIs = ({ label, fraction, locator }: Bookmark): string[] =>
  !label
    ? [percent(fraction)]
    : locator.href?.startsWith('#page=')
      ? [label]
      : [label, percent(fraction)];
