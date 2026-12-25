/** How the text index says which page of a PDF a paragraph is on: as the readers write a place in one. */
export const pageHref = (page: number) => `#page=${page}`;

export function pageOf(href: string): number | undefined {
  const page = /^#page=(\d+)$/.exec(href)?.[1];
  return page ? Number(page) : undefined;
}

/** What a run of pages is called where a PDF names no chapter. */
export const pagesLabel = (from: number, to: number) =>
  from < to ? `Pages ${from}–${to}` : `Page ${from}`;

export const isPagesLabel = (label: string) => /^Pages? \d+(–\d+)?$/.test(label);
