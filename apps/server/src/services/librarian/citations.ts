/** Where a citation in an answer points, so an app can open the reader or the player there. */
import { parseCiteCode, type Citation } from '@carrel/shared';
import type { Ctx } from '../context.js';
import { notFound } from '../../lib/http.js';
import { chapterText, firstWords, textChapters } from '../text.js';

/** Letter for letter the same length, so a place in the plain text is a place in the original. */
const plain = (s: string) =>
  s
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, '-')
    .replace(/\s/g, ' ')
    .toLowerCase();

/** The first of these quotes that is in the paragraph, as the book writes it. */
export function quoteIn(paragraph: string, quotes: string[]): string | null {
  const hay = plain(paragraph);
  for (const q of quotes) {
    const at = hay.indexOf(plain(q.trim()));
    if (at >= 0 && q.trim().length >= 3) return paragraph.slice(at, at + q.trim().length);
  }
  return null;
}

export async function resolveCitation(ctx: Ctx, code: string, quotes: string[]): Promise<Citation> {
  const gone = () => notFound('That passage isn’t in the library anymore.');
  const c = parseCiteCode(code);
  if (!c) throw gone();
  const [e] = await ctx.sql<
    { id: string; kind: 'ebook' | 'audiobook'; book_id: string; title: string }[]
  >`
    select e.id, e.kind, e.book_id, b.title from editions e join books b on b.id = e.book_id
    where e.id::text like ${`${c.edition}-%`} and b.deleted_at is null
      and exists (select 1 from text_segments s where s.edition_id = e.id) limit 1`;
  if (!e) throw gone();
  const chapter = (await textChapters(ctx, e.id)).find((x) => x.index === c.chapter);
  if (!chapter) throw gone();
  const { paragraphs } = await chapterText(ctx, e.id, c.chapter, c.paragraph, 1);
  const p = paragraphs[0];
  if (!p || p.n !== c.paragraph) throw gone();
  return {
    bookId: e.book_id,
    bookTitle: e.title,
    editionId: e.id,
    kind: e.kind,
    chapterLabel: chapter.label,
    paragraph: p.n,
    ...(p.startMs !== undefined
      ? { audioMs: p.startMs }
      : { href: p.href, phrase: quoteIn(p.text, quotes.slice(0, 5)) ?? firstWords(p.text) }),
  };
}
