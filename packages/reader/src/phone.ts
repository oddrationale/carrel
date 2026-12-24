/** Before the reader itself: where it gets the book from. See phone-page.ts. */
import type { PdfAssets } from './pdf/index.js';
import { createPhoneFiles, type FileBytes, type PhoneFile } from './phone-files.js';

/** Where each part of PDF.js is in the file next to this page. scripts/build-phone.mjs fills it in. */
declare const PDFJS_PARTS: Record<string, [begin: number, end: number]>;

declare global {
  interface Window {
    /** Only in the page that is part of the Android app. */
    carrelPhone?: {
      receive(answer: FileBytes): void;
      fetchBook(address: string): typeof fetch;
      pdfAssets: PdfAssets;
    };
  }
}

const files = createPhoneFiles((message) =>
  window.ReactNativeWebView?.postMessage(JSON.stringify(message)),
);
const size = Number(new URLSearchParams(location.search).get('size'));

const part = async (name: string) => {
  const at = Object.hasOwn(PDFJS_PARTS, name) ? PDFJS_PARTS[name] : undefined;
  if (!at) throw new Error(`No ${name}`);
  return new Blob(await files.read('pdfjs' satisfies PhoneFile, ...at));
};

window.carrelPhone = {
  receive: files.receive,
  fetchBook: (address) => files.fetchBook(address, size),
  pdfAssets: {
    worker: async () =>
      URL.createObjectURL(new Blob([await part('pdf.worker.mjs')], { type: 'text/javascript' })),
    read: async (name) => new Uint8Array(await (await part(name)).arrayBuffer()),
  },
};
