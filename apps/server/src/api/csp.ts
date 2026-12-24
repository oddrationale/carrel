/**
 * What pages from this server may load (Content-Security-Policy). Kept in a file without imports, so
 * the reader's browser tests run with the same policy.
 *
 * Books are other people's HTML, shown in frames that share this origin and so the reader's session.
 * - Scripts only run from the server's own files: one inside an EPUB could do anything the reader can.
 * - Nothing comes from another server, so a book can't tell its maker who opens it, when and where.
 * - A frame only holds a book (blob:), never another page that could pass for Carrel.
 *
 * blob: is a file out of the book, `unsafe-inline` for styles is for books, which use them everywhere,
 * and the worker unzips books. Forms are sent by our scripts, so no form needs to go anywhere itself.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' blob: data:",
  "font-src 'self' blob: data:",
  "media-src 'self' blob:",
  "connect-src 'self' blob:",
  'frame-src blob:',
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'self'",
].join('; ');

/**
 * PDF.js reads PDFs in a worker, and a worker goes by the policy of its own file. Only that one may compile
 * WebAssembly (for the picture formats browsers can't read): the pages, where the session is, still can't.
 * It loads its own code and fonts from here, and nothing else.
 */
const PDF_WORKER_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self'",
].join('; ');

export const cspFor = (path: string): string =>
  /^\/reader\/pdfjs-[\w.-]+\/pdf\.worker\.mjs$/.test(path) ? PDF_WORKER_CSP : CSP;
