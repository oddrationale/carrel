import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PDFJS_DIR, PDFJS_VERSION } from './assets.js';
import { CHUNK, DAMAGED, PdfError, PdfSource, type SourceOptions } from './source.js';

export type Pdfjs = typeof import('pdfjs-dist');

/** With the parts older browsers and web views don't have yet: PDF.js uses new ones as soon as they exist. */
export const loadPdfjs = (): Promise<Pdfjs> =>
  import('pdfjs-dist/legacy/build/pdf.mjs').catch((cause: unknown) => {
    throw new PdfError('failed', 'The PDF reader couldn’t be loaded. Try again.', { cause });
  });

/** Phones have less memory, and end the page when it uses too much. */
export const isSmall = () =>
  matchMedia('(pointer: coarse)').matches ||
  ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) < 4;

export interface OpenPdf {
  doc: PDFDocumentProxy;
  source: PdfSource;
  close(): void;
}

/** The number of pages is what the file says it is. A list of a thousand million would freeze the reader. */
const MAX_PAGES = 100_000;

/** With nothing on its way for this long, PDF.js isn't going to finish. */
const STUCK_MS = 45_000;

export async function openPdf(
  loading: Promise<Pdfjs>,
  opts: SourceOptions & {
    assetsUrl: string;
    /** The source, as soon as it is there: opening can be given up. */
    onSource?: (source: PdfSource) => void;
    /** A part can't be had any more, after the PDF was opened. */
    onLost?: (error: PdfError) => void;
  },
): Promise<OpenPdf> {
  const source = new PdfSource(opts);
  opts.onSource?.(source);
  let opened = false;
  let lost: (error: PdfError) => void = () => {};
  const failed = new Promise<never>((_, fail) => (lost = fail));
  failed.catch(() => {});
  let pending = 0;
  let lastNews = performance.now();

  let pdfjs: Pdfjs;
  try {
    // (Both at once: the reader's own code and the first part of the file.)
    [pdfjs] = await Promise.all([loading, source.open()]);
    if (pdfjs.version !== PDFJS_VERSION)
      throw new PdfError('failed', 'The PDF reader couldn’t be loaded. Try again.');
  } catch (error) {
    source.close();
    throw error;
  }

  const assets = new URL(`${PDFJS_DIR}/`, new URL(opts.assetsUrl, document.baseURI)).href;
  pdfjs.GlobalWorkerOptions.workerSrc = `${assets}pdf.worker.mjs`;

  class Transport extends pdfjs.PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      pending++;
      source
        .read(begin, end)
        .then(
          (bytes) => {
            if (!source.closed) this.onDataRange(begin, bytes);
          },
          (error: unknown) => {
            if (source.closed) return;
            const known =
              error instanceof PdfError
                ? error
                : new PdfError('connection', 'The server couldn’t be reached.', { cause: error });
            if (opened) opts.onLost?.(known);
            else lost(known);
          },
        )
        .finally(() => {
          pending--;
          lastNews = performance.now();
        });
    }
  }

  const small = isSmall();
  const task = pdfjs.getDocument({
    ...(source.whole
      ? { data: source.whole }
      : { range: new Transport(source.length, null), rangeChunkSize: CHUNK }),
    // Only what the pages on screen need, never the rest of the file "because it is there".
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: `${assets}cmaps/`,
    standardFontDataUrl: `${assets}standard_fonts/`,
    iccUrl: `${assets}iccs/`,
    wasmUrl: `${assets}wasm/`,
    // A picture is decoded whole before it is made smaller. Some files have one that would fill the memory.
    maxImageSize: small ? 2 ** 26 : 2 ** 28,
    canvasMaxAreaInBytes: small ? 2 ** 26 : 2 ** 28,
    enableXfa: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  source.whole = null;
  // (Asking for the password would go here. Without an answer PDF.js waits for ever.)
  task.onPassword = () =>
    lost(
      new PdfError('password', 'This PDF is locked with a password, and Carrel can’t open those.'),
    );
  const watch = setInterval(() => {
    if (pending || performance.now() - lastNews < STUCK_MS) return;
    lost(new PdfError('damaged', DAMAGED));
  }, 1000);

  const close = () => {
    source.close();
    void task.destroy().catch(() => {});
  };
  try {
    const doc = await Promise.race([task.promise, failed]);
    if (!(doc.numPages > 0 && doc.numPages <= MAX_PAGES)) throw new PdfError('damaged', DAMAGED);
    opened = true;
    source.patient = true;
    return { doc, source, close };
  } catch (error) {
    close();
    if (error instanceof PdfError) throw error;
    const name = error instanceof Error ? error.name : '';
    if (name === 'PasswordException')
      throw new PdfError(
        'password',
        'This PDF is locked with a password, and Carrel can’t open those.',
        {
          cause: error,
        },
      );
    throw new PdfError('damaged', DAMAGED, { cause: error });
  } finally {
    clearInterval(watch);
  }
}
