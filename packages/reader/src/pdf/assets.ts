/**
 * The folder in dist/ with what PDF.js loads by itself: its worker, character maps, fonts for PDFs that
 * don't bring their own, colour profiles and image decoders. scripts/build-pdfjs.mjs makes it.
 *
 * Browsers keep what is in it for a year, so its name has to change with its contents: the version of
 * PDF.js, then a number to raise when the patch in that script changes.
 */
export const PDFJS_VERSION = '6.5.438';
export const PDFJS_DIR = `pdfjs-${PDFJS_VERSION}-2`;

/** What the patched worker calls the picture it left out because it is too large (see the same script). */
export const LEFT_OUT = 'carrel_left_out';
