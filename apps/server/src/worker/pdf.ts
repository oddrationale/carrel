import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';

export interface PdfMeta {
  title?: string;
  author?: string;
  pageCount?: number;
  year?: number;
}

/** Read a PDF's details. Call it through parse.ts, which does this in a process of its own. */
export async function parsePdf(file: string): Promise<PdfMeta> {
  const buf = await readFile(file);
  const doc = await PDFDocument.load(buf, {
    ignoreEncryption: true,
    updateMetadata: false,
    throwOnInvalidObject: false,
  }).catch((error) => {
    if (!buf.subarray(0, 1024).includes('%PDF-')) throw error;
    return undefined;
  });
  if (!doc) return {};
  // Every detail is optional: encrypted PDFs and odd ones have titles, dates or page lists that can't be
  // read, and still open fine in a reader.
  const read = <T>(get: () => T): T | undefined => {
    try {
      return get();
    } catch {
      return undefined;
    }
  };
  const out: PdfMeta = {};
  const pages = read(() => doc.getPageCount());
  if (pages) out.pageCount = pages;
  // An encrypted PDF's strings are still scrambled here.
  if (doc.isEncrypted) return out;
  // Control characters mean text in an encoding that wasn't understood.
  const text = (s: string | undefined) =>
    s && !/[\p{Cc}\ufffd]/u.test(s.replace(/\s/g, ' ')) ? s.trim() : undefined;
  const title = text(read(() => doc.getTitle()));
  const author = text(read(() => doc.getAuthor()));
  if (title && !/^(untitled|microsoft word|document)/i.test(title)) out.title = title;
  if (author) out.author = author;
  const created = read(() => doc.getCreationDate());
  if (created && !Number.isNaN(created.getTime())) out.year = created.getFullYear();
  return out;
}
