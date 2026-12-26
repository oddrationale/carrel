import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

export interface PdfCover {
  large: Uint8Array;
  small: Uint8Array;
  aspect: number;
}

/** Runs only in the one-file parser process. */
export async function drawPdfCover(file: string): Promise<PdfCover | undefined> {
  // The renderer gets bytes and local font resources only, and cannot fetch via PDF.js.
  globalThis.fetch = async () => {
    throw new Error('PDF cover rendering cannot fetch.');
  };
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const home = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const task = pdfjs.getDocument({
    data: new Uint8Array(await readFile(file)),
    cMapUrl: `${home}/cmaps/`,
    standardFontDataUrl: `${home}/standard_fonts/`,
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    wasmUrl: `${home}/wasm/`,
    useWasm: true,
    enableXfa: false,
    stopAtErrors: true,
    maxImageSize: 24_000_000,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const { width, height } = page.getViewport({ scale: 1 });
    if (!Number.isFinite(width + height) || width <= 0 || height <= 0) return undefined;
    const viewport = page.getViewport({ scale: 900 / Math.max(width, height) });
    const factory = pdf.canvasFactory as {
      create(
        width: number,
        height: number,
      ): {
        canvas: {
          toBuffer(format: 'image/jpeg'): Buffer;
        };
        context: {
          drawImage(image: object, x: number, y: number, w: number, h: number): void;
          getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
        };
      };
    };
    const w = Math.ceil(viewport.width);
    const h = Math.ceil(viewport.height);
    const { canvas, context } = factory.create(w, h);
    await page.render({ canvas, viewport, annotationMode: pdfjs.AnnotationMode.DISABLE }).promise;
    // PDF.js can skip an image it could not decode. A wholly white result is of no use as a cover.
    if (!context.getImageData(0, 0, w, h).data.some((channel) => channel < 255)) return undefined;
    const scale = Math.min(1, 320 / w);
    const smallW = Math.ceil(w * scale);
    const smallH = Math.ceil(h * scale);
    const small = factory.create(smallW, smallH);
    small.context.drawImage(canvas, 0, 0, smallW, smallH);
    return {
      large: canvas.toBuffer('image/jpeg'),
      small: small.canvas.toBuffer('image/jpeg'),
      aspect: w / h,
    };
  } catch (e) {
    if (e instanceof pdfjs.InvalidPDFException || e instanceof pdfjs.PasswordException)
      return undefined;
    throw e;
  } finally {
    await task.destroy();
  }
}
