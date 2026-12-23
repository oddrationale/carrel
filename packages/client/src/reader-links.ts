/**
 * The Android app shows a book on the server's reader page, which talks to the app. Only that page may: a
 * link in the book goes to the phone's browser, so another site never shows up inside Carrel.
 */

/** An address without its query and fragment. */
const pageOf = (url: string) => url.split(/[?#]/, 1)[0]!;

/** Whether this is the reader page that opened (`readerPage`; null while it's still opening). */
export const isReaderPage = (url: string, readerPage: string | null): boolean =>
  readerPage === null || pageOf(url) === pageOf(readerPage);

/** What to do with an address the reader wants to go to: `outside` is the phone's browser or mail app. */
export function readerLink(url: string, readerPage: string | null): 'stay' | 'outside' | 'block' {
  // (blob: and about: are the frames that hold the book's own chapters.)
  if (isReaderPage(url, readerPage) || /^(blob|about):/i.test(url)) return 'stay';
  return /^(https?|mailto):/i.test(url) ? 'outside' : 'block';
}
