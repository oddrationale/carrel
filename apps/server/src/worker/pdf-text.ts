/**
 * The text of a PDF, by page, for search and for reading (`text_segments`). PDF.js reads it, without drawing
 * anything. It runs nothing a file brings along, and is given no address to fetch from. A page is a spine
 * document of its own here, `#page=12`, which is also how the readers write a place in a PDF.
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { pageHref, pagesLabel } from '../lib/pdf-pages.js';
import type { EpubSegment } from './epub.js';

/** Why a PDF has no text to read: no text in it (a scan), a password, or a damaged file. */
export type PdfTextProblem = 'no_text' | 'locked' | 'damaged';

export interface PdfText {
  pageCount: number;
  segments: EpubSegment[];
}

interface Line {
  text: string;
  x: number;
  /** From the top of the page as it is shown, to the line the letters stand on */
  y: number;
  right: number;
  size: number;
}

interface Paragraph {
  text: string;
  y: number;
}

/** Where an entry of the PDF's contents list leads. */
interface Entry {
  label: string;
  page: number;
  y: number;
}

/** Pages in a group, when a PDF has no contents list. */
const GROUP = 20;
/** While its entries are longer than this on average, the next level of a contents list is used too. */
const LONG_CHAPTER = 30;
/** A page with fewer letters than this may be a picture, with a stamp on it or what a scanner took for words. */
const FEW_LETTERS = 100;

const letters = (s: string) => s.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
const clean = (s: string) =>
  s
    // (Also characters that only the file's own font knows, such as a bullet's.)
    .replace(/[\p{Cc}\p{Co}\s]+/gu, ' ')
    .replace(/\u00ad/g, '')
    // The dots of a printed table of contents.
    .replace(/(?: ?\.){5,}/g, ' …')
    .trim();

async function linesOf(page: PDFPageProxy): Promise<Line[]> {
  const { items } = await page.getTextContent();
  const viewport = page.getViewport({ scale: 1 });
  const lines: Line[] = [];
  let line: Line | undefined;
  for (const item of items) {
    if (!('str' in item)) continue;
    if (item.str) {
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]) as [
        number,
        number,
      ];
      line ??= { text: '', x, y, right: x, size: 0 };
      line.text += item.str;
      if (item.str.trim()) {
        line.right = Math.max(line.right, x + item.width);
        line.size = Math.max(line.size, item.height);
      }
    }
    if (item.hasEOL && line) {
      lines.push(line);
      line = undefined;
    }
  }
  if (line) lines.push(line);
  return lines
    .map((l) => ({ ...l, text: clean(l.text) }))
    .filter((l) => l.text)
    .map((l) => ({ ...l, size: l.size || 10 }));
}

/**
 * Leaves out running headers and page numbers: one of the two lines at the top or bottom of a page that is there
 * on three pages or more, the same or with a number that goes up with the pages. The first time it stays, as it
 * can be a chapter's title.
 */
function withoutHeaders(pages: Line[][]): Line[][] {
  const keys = (l: Line, page: number) => {
    // (The page's number comes first or last: "12 of 300", "Chapter 3 · 45".)
    const numbers = [...l.text.matchAll(/\d+/g)];
    return [...new Set([numbers[0], numbers.at(-1)])].map((n) =>
      n
        ? `${l.text.slice(0, n.index)}<${Number(n[0]) - page}>${l.text.slice(n.index + n[0].length)}`
        : l.text,
    );
  };
  const outer = pages.map((lines, page) => {
    const byHeight = [...lines].sort((a, b) => a.y - b.y);
    return [byHeight.slice(0, 2), byHeight.slice(2).slice(-2).reverse()].map((end) =>
      end.map((line) => ({ line, keys: keys(line, page) })),
    );
  });
  const pagesWith = new Map<string, number>();
  for (const ends of outer)
    for (const k of new Set(ends.flat().flatMap((l) => l.keys)))
      pagesWith.set(k, (pagesWith.get(k) ?? 0) + 1);
  const seen = new Set<string>();
  return pages.map((lines, i) => {
    const drop = new Set<Line>();
    for (const end of outer[i]!)
      for (const { line, keys } of end) {
        const k = keys.find((x) => pagesWith.get(x)! > 2);
        // (A line further in only counts when what is outside of it goes too.)
        if (!k) break;
        if (seen.has(k) || !/\p{L}/u.test(line.text)) drop.add(line);
        seen.add(k);
      }
    return lines.filter((l) => !drop.has(l));
  });
}

/** Whether `b`, the line after `a`, begins a paragraph. `gap` is how far apart lines usually are on this page. */
function begins(a: Line, b: Line, gap: number, right: number): boolean {
  if (Math.abs(a.size - b.size) > 0.15 * Math.max(a.size, b.size)) return true;
  // At the top of the next column a sentence goes on.
  if (b.y < a.y) return /[.!?:”"’)]$/.test(a.text);
  if (b.y - a.y > 1.4 * gap) return true;
  if (b.x > a.x + 0.8 * b.size) return true;
  return /[.!?:”"]$/.test(a.text) && a.right < right - 4 * a.size;
}

/** `compounds`: words that have a hyphen in the middle of a line somewhere, and so keep it at the end of one. */
function paragraphsOf(lines: Line[], compounds: Set<string>): Paragraph[] {
  const gaps = lines
    .slice(1)
    .map((l, i) => l.y - lines[i]!.y)
    .filter((d) => d > 1)
    .sort((a, b) => a - b);
  // (Not the middle one: on a page with little on it, most are between paragraphs.)
  const gap = gaps[Math.floor(gaps.length / 4)] ?? Infinity;
  const right = Math.max(...lines.map((l) => l.right));
  const out: Paragraph[] = [];
  lines.forEach((l, i) => {
    const before = lines[i - 1];
    const p = out.at(-1);
    if (!before || !p || begins(before, l, gap, right)) out.push({ text: l.text, y: l.y });
    else {
      // A word split at the end of a line is put together again.
      const [start] = /\p{L}+[-‐]$/u.exec(p.text) ?? [];
      const [end] = /^\p{Ll}+/u.exec(l.text) ?? [];
      if (!start || !end) p.text += ` ${l.text}`;
      else if (compounds.has((start + end).toLowerCase())) p.text += l.text;
      else p.text = p.text.slice(0, -1) + l.text;
    }
  });
  return out;
}

/** The PDF's contents list, in the order of its pages. Empty when it leads nowhere in particular. */
async function contentsOf(doc: PDFDocumentProxy): Promise<Entry[]> {
  type Node = Awaited<ReturnType<typeof doc.getOutline>>[number];
  const list: { label: string; level: number; dest: unknown }[] = [];
  const add = (nodes: Node[], level: number, above = '') => {
    for (const { title, dest, items } of nodes) {
      const label = above + (clean(title) || 'Untitled');
      // (One entry over all the others is the book itself.)
      const book = !level && nodes.length === 1;
      if (dest && !book) list.push({ label, level, dest });
      add(items, book ? 0 : level + 1, book ? '' : `${label} / `);
    }
  };
  add((await doc.getOutline().catch(() => null)) ?? [], 0);
  // Down to the chapters, but not to each section in them.
  const upTo = (level: number) => list.filter((e) => e.level <= level);
  let level = 0;
  while (upTo(level).length < list.length && upTo(level).length < doc.numPages / LONG_CHAPTER)
    level++;

  const out: Entry[] = [];
  for (const { label, dest } of upTo(level)) {
    try {
      const to = typeof dest === 'string' ? await doc.getDestination(dest) : (dest as unknown[]);
      const at = to?.[0];
      const page =
        typeof at === 'number'
          ? at + 1
          : (await doc.getPageIndex(at as { num: number; gen: number })) + 1;
      if (page > doc.numPages) continue;
      const [, kind, a, b] = to as [unknown, { name?: string } | undefined, unknown, unknown];
      const top =
        kind?.name === 'XYZ' ? b : kind?.name === 'FitH' || kind?.name === 'FitBH' ? a : null;
      const viewport =
        typeof top === 'number' ? (await doc.getPage(page)).getViewport({ scale: 1 }) : null;
      out.push({
        label,
        page,
        y: (viewport?.convertToViewportPoint(0, top as number)[1] as number) ?? 0,
      });
    } catch {
      /* It leads nowhere. */
    }
  }
  out.sort((a, b) => a.page - b.page || a.y - b.y);
  return out.some((e) => e.page !== out[0]!.page || e.y !== out[0]!.y) ? out : [];
}

/** The chapter of each paragraph, asked for in order. */
function chapterLabels(contents: Entry[], pageCount: number) {
  let next = 0;
  let label = contents[0] ? pagesLabel(1, Math.max(1, contents[0].page - 1)) : '';
  return (page: number, y: number) => {
    if (!contents.length) {
      const from = page - ((page - 1) % GROUP);
      return pagesLabel(from, Math.min(from + GROUP - 1, pageCount));
    }
    const passed: Entry[] = [];
    // (Some lead to the line itself and not to just above it.)
    for (
      let e = contents[next];
      e && (e.page < page || (e.page === page && e.y <= y + 4));
      e = contents[++next]
    )
      passed.push(e);
    // Several can begin at the same place. A part is in its chapter's name already.
    const here = passed.filter((e) => e.page === page).map((e) => e.label);
    if (here.length)
      label = here.filter((l) => !here.some((x) => x.startsWith(`${l} / `))).join('; ');
    else if (passed.length) label = passed.at(-1)!.label;
    return label;
  };
}

async function textOf(doc: PDFDocumentProxy): Promise<PdfText | { problem: PdfTextProblem }> {
  const pageCount = doc.numPages;
  const all: Line[][] = [];
  let failed = 0;
  for (let n = 1; n <= pageCount; n++) {
    try {
      const page = await doc.getPage(n);
      all.push(await linesOf(page));
      page.cleanup();
    } catch {
      failed++;
      all.push([]);
    }
  }
  if (failed === pageCount) return { problem: 'damaged' };

  const pages = withoutHeaders(all);
  const readable = pages.filter(
    (lines) => letters(lines.map((l) => l.text).join('')) >= FEW_LETTERS,
  );
  if (readable.length < pageCount / 5) return { problem: 'no_text' };

  const compounds = new Set(
    pages.flatMap((lines) =>
      lines.flatMap((l) => l.text.toLowerCase().match(/\p{L}+[-‐]\p{L}+/gu) ?? []),
    ),
  );
  const labelAt = chapterLabels(await contentsOf(doc), pageCount);
  const segments = pages.flatMap((lines, i) =>
    paragraphsOf(lines, compounds).map((p, para) => ({
      spineIndex: i,
      spineHref: pageHref(i + 1),
      para,
      chapterLabel: labelAt(i + 1, p.y),
      text: p.text.slice(0, 20_000),
    })),
  );
  return { pageCount, segments };
}

/** Read a PDF's text. Call it through parse.ts, which does this in a process of its own. */
export async function parsePdfText(file: string): Promise<PdfText | { problem: PdfTextProblem }> {
  const data = new Uint8Array(await readFile(file));
  // (Of a page that is given up on, say. The time limit is there for a file that never gets anywhere.)
  process.on('unhandledRejection', () => {});
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const home = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const task = pdfjs.getDocument({
    data,
    cMapUrl: `${home}/cmaps/`,
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    useWasm: false,
    enableXfa: false,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    return await textOf(await task.promise);
  } catch (e) {
    return { problem: e instanceof pdfjs.PasswordException ? 'locked' : 'damaged' };
  }
}
