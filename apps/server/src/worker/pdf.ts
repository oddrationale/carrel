import { readFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';

export interface PdfMeta {
  title?: string;
  author?: string;
  pageCount?: number;
  year?: number;
}

export async function parsePdf(file: string): Promise<PdfMeta> {
  const buf = await readFile(file);
  const doc = await PDFDocument.load(buf, {
    ignoreEncryption: true,
    updateMetadata: false,
    throwOnInvalidObject: false,
  });
  const out: PdfMeta = { pageCount: doc.getPageCount() };
  const title = doc.getTitle()?.trim();
  const author = doc.getAuthor()?.trim();
  if (title && !/^(untitled|microsoft word|document)/i.test(title)) out.title = title;
  if (author) out.author = author;
  const created = doc.getCreationDate();
  if (created && !Number.isNaN(created.getTime())) out.year = created.getFullYear();
  return out;
}
