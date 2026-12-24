import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PDFJS_DIR, PDFJS_VERSION } from './assets.js';
import { CHUNK, DAMAGED, PdfError, PdfSource, type SourceOptions } from './source.js';
import type { PdfAssets } from './types.js';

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
  /** Rejects when a part that is needed can't be had. Until `reading`. */
  failed: Promise<never>;
  /** It is open and shown: from now on, wait for what doesn't come (and tell `onLost` what never will). */
  reading(): void;
  close(): void;
}

const MB = 1024 * 1024;

/** One below the other, more pages than this would be taller than a browser can show, unless they are tiny. */
const MAX_PAGES = 20_000;

/** With nothing on its way for this long, PDF.js isn't going to finish. */
const STUCK_MS = 45_000;

const FOLDERS = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };

/** What PDF.js gets its files with, when they don't have an address. */
const readerOf = (assets: PdfAssets) =>
  class {
    fetch({ kind, filename }: { kind: keyof typeof FOLDERS; filename: string }) {
      return assets.read(`${FOLDERS[kind]}/${filename}`);
    }
  };

export async function openPdf(
  loading: Promise<Pdfjs>,
  opts: Omit<SourceOptions, 'maxWhole'> & {
    /** Go on trying for as long as it takes. */
    patient?: boolean;
    assetsUrl: string;
    assets?: PdfAssets;
    /** The source, as soon as it is there: opening can be given up. */
    onSource?: (source: PdfSource) => void;
    /** A part can't be had any more, after `reading`. */
    onLost?: (error: PdfError) => void;
  },
): Promise<OpenPdf> {
  const small = isSmall();
  const source = new PdfSource({ ...opts, maxWhole: (small ? 32 : 256) * MB });
  source.patient = !!opts.patient;
  opts.onSource?.(source);
  let opened = false;
  let lost: (error: PdfError) => void = () => {};
  const failed = new Promise<never>((_, fail) => (lost = fail));
  failed.catch(() => {});
  let pending = 0;
  let lastNews = performance.now();

  let pdfjs: Pdfjs;
  let worker: string | undefined;
  try {
    // (Both at once: the reader's own code and the first part of the file.)
    [pdfjs, worker] = await Promise.all([loading, opts.assets?.worker(), source.open()]);
    if (pdfjs.version !== PDFJS_VERSION)
      throw new PdfError('failed', 'The PDF reader couldn’t be loaded. Try again.');
    source.signal.throwIfAborted();
  } catch (error) {
    source.close();
    throw error;
  }

  const assets = new URL(`${PDFJS_DIR}/`, new URL(opts.assetsUrl, document.baseURI)).href;
  pdfjs.GlobalWorkerOptions.workerSrc = worker ?? `${assets}pdf.worker.mjs`;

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
    ...(opts.assets ? { useWorkerFetch: false, BinaryDataFactory: readerOf(opts.assets) } : {}),
    // A picture with more pixels than the second number (four bytes each) is made smaller. On a phone a page
    // of A4 scanned at 300 dots per inch (8.7 million) stays whole. But most kinds are decoded whole first,
    // so one with more than the first number, which would fill the memory, is left out.
    maxImageSize: small ? 40_000_000 : 2 ** 28,
    canvasMaxAreaInBytes: small ? 12_000_000 * 4 : 2 ** 28,
    enableXfa: false,
    // The browser's own decoder is quicker. But Chrome on a computer holds on to half a gigabyte of what it made.
    isImageDecoderSupported: small,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  source.whole = null;
  // (Asking for the password would go here. Without an answer PDF.js waits for ever.)
  task.onPassword = () =>
    lost(
      new PdfError('password', 'This PDF is locked with a password, and Carrel can’t open those.'),
    );
  // (PDF.js would wait for ever for what a closed source doesn't send.)
  source.signal.addEventListener('abort', () =>
    lost(new PdfError('connection', 'The book was closed.')),
  );
  const watch = setInterval(() => {
    if (pending || performance.now() - lastNews < STUCK_MS) return;
    lost(new PdfError('damaged', DAMAGED));
  }, 1000);

  const close = () => {
    clearInterval(watch);
    source.close();
    void task.destroy().catch(() => {});
  };
  try {
    const doc = await Promise.race([task.promise, failed]);
    if (!(doc.numPages > 0)) throw new PdfError('damaged', DAMAGED);
    if (doc.numPages > MAX_PAGES)
      throw new PdfError('too-large', 'It has more pages than Carrel can show.');
    const reading = () => {
      opened = true;
      source.patient = true;
      clearInterval(watch);
    };
    return { doc, source, failed, reading, close };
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
  }
}
