/**
 * A place in a PDF: a page, and how far down it the top of the screen is. It is saved in the `href` of an
 * ordinary locator, as `#page=12&y=0.25`, with the fraction of the book beside it:
 *
 * - Every server and app keeps `href` as it is, so nothing has to know about PDFs to store or sync it.
 * - `#page=12` is also how links to a page of a PDF are written everywhere else.
 * - The place doesn't depend on the screen, the zoom or the fit.
 */
export interface PdfPlace {
  /** From 1. */
  page: number;
  /** 0..1 down the page. */
  y: number;
}

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function formatPlace({ page, y }: PdfPlace): string {
  const down = Number(clamp(y, 0, 1).toFixed(4));
  return down > 0 ? `#page=${page}&y=${down}` : `#page=${page}`;
}

/** Null for anything that isn't a place in a PDF. */
export function parsePlace(href: string | undefined): PdfPlace | null {
  const at = href?.indexOf('#') ?? -1;
  if (at < 0) return null;
  const params = new URLSearchParams(href!.slice(at + 1));
  const page = Number(params.get('page') || NaN);
  if (!Number.isInteger(page) || page < 1) return null;
  const y = Number(params.get('y') ?? 0);
  return { page, y: Number.isFinite(y) ? clamp(y, 0, 1) : 0 };
}

/** 0..1 through the book, counting every page the same. */
export const fractionOf = ({ page, y }: PdfPlace, pageCount: number): number =>
  pageCount > 0 ? clamp((page - 1 + clamp(y, 0, 1)) / pageCount, 0, 1) : 0;

export function placeAtFraction(fraction: number, pageCount: number): PdfPlace {
  const pages = clamp(fraction, 0, 1) * pageCount;
  const page = clamp(Math.floor(pages) + 1, 1, Math.max(1, pageCount));
  return { page, y: clamp(pages - (page - 1), 0, 1) };
}

/**
 * Where to open. The page counts when the PDF has it. If it doesn't, the file isn't the one the place was
 * saved in, and the fraction is the better guess.
 */
export function placeFor(
  locator: { href?: string; fraction?: number } | null | undefined,
  pageCount: number,
): PdfPlace | null {
  const place = parsePlace(locator?.href);
  if (place && place.page <= pageCount) return place;
  if (typeof locator?.fraction === 'number') return placeAtFraction(locator.fraction, pageCount);
  return place && { page: Math.max(1, pageCount), y: 0 };
}
