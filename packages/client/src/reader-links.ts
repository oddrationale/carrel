/**
 * The Android app shows a book on the server's reader page, which talks to the app. Only that page may: a
 * link in the book goes to the phone's browser, so another site never shows up inside Carrel.
 *
 * `readerUrl` is always the address the app itself opened, never one that came from the web view.
 */

/** "https://books.example" of a web address, or null. */
const originOf = (url: string): string | null =>
  /^https?:\/\/[^/?#\\]+/i
    .exec(url)?.[0]
    .toLowerCase()
    .replace(/^(https:.*):443$|^(http:.*):80$/, '$1$2') ?? null;

/** What follows the origin, without query and fragment: "/reader/". */
const pathOf = (url: string): string =>
  url.replace(/^https?:\/\/[^/?#\\]+/i, '').split(/[?#]/, 1)[0]!;

const samePage = (url: string, readerUrl: string): boolean =>
  originOf(url) !== null &&
  originOf(url) === originOf(readerUrl) &&
  pathOf(url) === pathOf(readerUrl);

/**
 * Whether a message came from the reader page. `source` is what the web view gives with it: only the page's
 * origin ("https://books.example") on most phones, its whole address on those with an old web view.
 */
export const isFromReader = (source: string, readerUrl: string): boolean =>
  samePage(source, readerUrl) ||
  (/^\/?$/.test(pathOf(source)) &&
    originOf(source) !== null &&
    originOf(source) === originOf(readerUrl));

/** What to do with an address the reader wants to go to: `outside` is the phone's browser or mail app. */
export function readerLink(url: string, readerUrl: string): 'stay' | 'outside' | 'block' {
  // (blob: and about: are the frames that hold the book's own chapters.)
  if (samePage(url, readerUrl) || /^(blob|about):/i.test(url)) return 'stay';
  return /^(https?|mailto):/i.test(url) ? 'outside' : 'block';
}
