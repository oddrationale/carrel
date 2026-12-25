/**
 * Reading a book as text, sized for an agent: its chapters, then a chapter's paragraphs a page at a
 * time. Works on the text index (`text_segments`): an ebook's paragraphs, or the lines of an
 * audiobook's transcript. A chapter is a run of paragraphs with the same chapter label, in book order.
 * In a PDF each page is a document (`#page=12`), and one that names no chapters has groups of pages instead.
 */
import type { CardSource, Edition } from '@carrel/shared';
import type { AppCtx, PersonCtx } from './context.js';
import { editionInLibrary } from './access.js';
import { badRequest, notFound } from '../lib/http.js';
import { inQuotes } from '../lib/names.js';
import { isPagesLabel } from '../lib/pdf-pages.js';
import {
  choosePreferred,
  editionFromRow,
  editionsOfBook,
  editionsThatCount,
  inViewersBook,
} from './books.js';

export interface TextChapter {
  index: number;
  label: string;
  /** Spine document the chapter starts in (ebooks) */
  href: string;
  paragraphs: number;
  characters: number;
  /** Where it starts and ends, 0..1 of the edition's text, or of a PDF's pages: as a place in it is saved */
  start: number;
  end: number;
  /** Transcripts: when it starts in the audio */
  startMs?: number;
}

export interface TextParagraph {
  /** Number inside the chapter, from 1 */
  n: number;
  href: string;
  para: number;
  text: string;
  startMs?: number;
}

/**
 * Every paragraph of an edition with its chapter number (a new one each time the label changes); none of
 * one the viewer can't see.
 */
const numbered = (ctx: PersonCtx, editionId: string) => ctx.sql`
  select g.*, row_number() over (partition by chapter order by spine_index, para)::int as n
  from (
    select s.*, (sum(brk) over (order by spine_index, para rows unbounded preceding))::int as chapter
    from (
      select s.id, spine_index, spine_href, para, chapter_label, text, start_ms, length(text) as len,
        case when e.format = 'pdf' then spine_index::float8 / greatest(e.page_count, 1) end as at_page,
        case when lag(chapter_label) over (order by spine_index, para) is distinct from chapter_label then 1 else 0 end as brk
      from text_segments s join editions e on e.id = s.edition_id
      where e.id = ${editionId}::uuid and ${editionInLibrary(ctx, 'e')}
    ) s
  ) g`;

export async function textChapters(ctx: PersonCtx, editionId: string): Promise<TextChapter[]> {
  const rows = await ctx.sql<
    {
      chapter: number;
      label: string;
      href: string;
      paragraphs: number;
      characters: number;
      start_ms: number | null;
      at_page: number | null;
    }[]
  >`
    with p as (${numbered(ctx, editionId)})
    select chapter, min(chapter_label) as label, (array_agg(spine_href order by n))[1] as href,
      count(*)::int as paragraphs, sum(len)::int as characters, min(start_ms) as start_ms,
      min(at_page) as at_page
    from p group by chapter order by chapter`;
  const total = rows.reduce((n, r) => n + r.characters, 0) || 1;
  let at = 0;
  return rows.map((r, i) => {
    const start = r.at_page ?? at / total;
    at += r.characters;
    return {
      index: r.chapter,
      label: r.label,
      href: r.href,
      paragraphs: r.paragraphs,
      characters: r.characters,
      start,
      end: r.at_page === null ? at / total : (rows[i + 1]?.at_page ?? 1),
      ...(r.start_ms != null ? { startMs: Number(r.start_ms) } : {}),
    };
  });
}

/** Paragraphs of one chapter from number `from`, up to `maxChars` (always at least one). */
export async function chapterText(
  ctx: PersonCtx,
  editionId: string,
  chapter: number,
  from: number,
  maxChars: number,
): Promise<{ paragraphs: TextParagraph[]; next: number | null }> {
  const rows = await ctx.sql<
    { n: number; spine_href: string; para: number; text: string; start_ms: number | null }[]
  >`
    with p as (${numbered(ctx, editionId)}),
    c as (select n, spine_href, para, text, start_ms, sum(len + 8) over (order by n) - len - 8 as before
          from p where chapter = ${chapter} and n >= ${from})
    select n, spine_href, para, text, start_ms from c where before < ${maxChars} order by n`;
  if (!rows.length) return { paragraphs: [], next: null };
  const last = rows[rows.length - 1]!.n;
  const [more] = await ctx.sql`
    with p as (${numbered(ctx, editionId)}) select 1 from p where chapter = ${chapter} and n > ${last} limit 1`;
  return {
    paragraphs: rows.map((r) => ({
      n: r.n,
      href: r.spine_href,
      para: r.para,
      text: r.text,
      ...(r.start_ms != null ? { startMs: Number(r.start_ms) } : {}),
    })),
    next: more ? last + 1 : null,
  };
}

/** The edition to read: the one asked for, else the book's chosen ebook, else any edition with text. */
export async function readableEdition(
  ctx: PersonCtx,
  bookId: string,
  editionId?: string,
): Promise<Edition> {
  const rows = await editionsOfBook(ctx, bookId);
  if (!rows.length) throw notFound('Book not found.');
  const editions = rows.map(editionFromRow);
  const withText = new Set(
    (
      await ctx.sql<{ id: string }[]>`
        select e.id from editions e where e.book_id = ${bookId}::uuid
          and exists (select 1 from text_segments s where s.edition_id = e.id)`
    ).map((r) => r.id),
  );
  if (editionId) {
    const e = editions.find((x) => x.id === editionId);
    if (!e) throw notFound('That edition isn’t part of this book.');
    if (!withText.has(e.id)) throw badRequest(await noText(ctx, e), 'no_text');
    return e;
  }
  const preferred = choosePreferred(editions);
  const choose = (from: Edition[]) =>
    from.find((e) => e.id === preferred.ebook && withText.has(e.id)) ??
    from.find((e) => e.kind === 'ebook' && withText.has(e.id)) ??
    from.find((e) => e.id === preferred.audiobook && withText.has(e.id)) ??
    from.find((e) => withText.has(e.id));
  // The full book's text comes before an excerpt or adaptation, unless the owner picked one to read.
  const picked = editions.find(
    (e) => e.kind === 'ebook' && e.preferred && inViewersBook(e) && withText.has(e.id),
  );
  const pick =
    picked ?? choose(editionsThatCount(editions)) ?? choose(editions.filter(inViewersBook));
  if (pick) return pick;
  const pdf = editions.find((e) => e.format === 'pdf' && inViewersBook(e));
  throw badRequest(
    pdf
      ? await noText(ctx, pdf)
      : 'This book has no text to read here: no EPUB or PDF, and no transcript of its audiobook. ' +
          'Its files can be downloaded with get_download_links.',
    'no_text',
  );
}

/** Notes why PDFs have no text, by edition, so that they aren't read again: a row of `settings`. */
export const NO_PDF_TEXT = 'pdfsWithoutText';

const LINKS = 'get_download_links gives links to the file.';
const WHY_NO_PDF_TEXT = {
  no_text:
    'This PDF has no text in it that Carrel can read. Its pages are probably pictures, as in a scan. ' +
    `The user can read it in the app, and ${LINKS} If you can look at pages as pictures, you can read it from there.`,
  locked: `This PDF is locked with a password, so Carrel can’t read its text or open it. ${LINKS}`,
  too_big: `This PDF is too big for Carrel to read its text. The user can open it in the app, and ${LINKS}`,
  damaged: `This PDF is damaged, and Carrel can’t read its text. ${LINKS}`,
};
export type NoPdfText = keyof typeof WHY_NO_PDF_TEXT;

async function noText(ctx: PersonCtx, e: Edition): Promise<string> {
  if (e.kind === 'audiobook')
    return 'This audiobook has no transcript, so there is no text to read.';
  if (e.format !== 'pdf')
    return `Carrel can’t read the text of this ${e.format.toUpperCase()} edition. Download the file instead.`;
  const [note] = await ctx.sql<{ why: NoPdfText | null }[]>`
    select value->>${e.id} as why from settings where key = ${NO_PDF_TEXT}`;
  return note?.why
    ? WHY_NO_PDF_TEXT[note.why]
    : `Carrel hasn’t read the text of this PDF yet. It does so in the background, usually within minutes of a PDF being added. Try again a little later. Meanwhile, ${LINKS}`;
}

/** A PDF without a contents list: its "chapters" are only groups of pages. */
export const onlyPages = (chapters: TextChapter[]) => chapters.every((c) => isPagesLabel(c.label));

/** Find a chapter by number, or by label ("Chapter 3", case and spacing ignored). */
export function findChapter(chapters: TextChapter[], which: number | string): TextChapter {
  if (typeof which === 'number') {
    const c = chapters.find((x) => x.index === which);
    if (!c) throw badRequest(`There’s no chapter ${which}; this edition has ${chapters.length}.`);
    return c;
  }
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const want = norm(which);
  const c =
    chapters.find((x) => norm(x.label) === want) ??
    chapters.find((x) => norm(x.label).startsWith(want));
  if (!c)
    throw badRequest(
      `There’s no chapter called “${inQuotes(which)}”. read_text without a chapter lists them all.`,
    );
  return c;
}

/** Where a flashcard comes from, for its `source`: chapter label plus the exact paragraph. */
export async function cardSource(
  ctx: PersonCtx,
  editionId: string,
  chapters: TextChapter[],
  chapter: number,
  paragraph?: number,
): Promise<CardSource> {
  const c = findChapter(chapters, chapter);
  const label = c.label || `Section ${c.index}`;
  const { paragraphs } = await chapterText(ctx, editionId, chapter, paragraph ?? 1, 1);
  const p = paragraphs[0];
  if (!p || (paragraph && p.n !== paragraph))
    throw badRequest(
      `“${inQuotes(label)}” has ${c.paragraphs} paragraphs; there’s no paragraph ${paragraph}.`,
    );
  return {
    label,
    locator:
      p.startMs !== undefined
        ? { editionId, audioMs: p.startMs }
        : { editionId, href: p.href, para: p.para },
  };
}

// ---------------------------------------------------------------------------- links into the app

/** Enough of a paragraph to find it again in the reader. */
export const firstWords = (text: string) =>
  text.split(/\s+/).filter(Boolean).slice(0, 8).join(' ').slice(0, 80);

const site = (app: AppCtx) => app.config.publicUrl.replace(/\/+$/, '');

export const appLink = {
  book: (app: AppCtx, id: string) => `${site(app)}/books/${id}`,
  deck: (app: AppCtx, id: string) => `${site(app)}/study/decks/${id}`,
  item: (app: AppCtx, bookId: string, id: string) => `${site(app)}/books/${bookId}/notes/${id}`,
  /** Opens the reader at a paragraph (found by its first words), or the player at a time. */
  passage(
    app: AppCtx,
    editionId: string,
    p: { href?: string; text?: string; startMs?: number },
  ): string {
    if (p.startMs !== undefined)
      return `${site(app)}/listen/${editionId}?at=${Math.max(0, Math.round(p.startMs))}`;
    const q = new URLSearchParams();
    if (p.href) q.set('href', p.href);
    const words = firstWords(p.text ?? '');
    if (words) q.set('q', words);
    const s = q.toString();
    return `${site(app)}/read/${editionId}${s ? `?${s}` : ''}`;
  },
};

/** Chapter and paragraph number of search hits in one edition, and how far into it they are. */
export async function locateHits(
  ctx: PersonCtx,
  editionId: string,
  hits: { href: string; para: number }[],
): Promise<({ chapter: number; n: number; at: number; text: string } | undefined)[]> {
  if (!hits.length) return [];
  const rows = await ctx.sql<
    { spine_href: string; para: number; chapter: number; n: number; at: number; text: string }[]
  >`
    with p as (${numbered(ctx, editionId)}),
    c as (select spine_href, para, chapter, n, text,
            coalesce(at_page, (sum(len) over (order by spine_index, para) - len)::float8 / greatest(sum(len) over (), 1)) as at
          from p)
    select * from c where para = any(${hits.map((h) => h.para)}::int[])
      and spine_href = any(${[...new Set(hits.map((h) => h.href))]}::text[])`;
  return hits.map((h) => rows.find((r) => r.spine_href === h.href && r.para === h.para));
}
