/**
 * Reads the text of PDFs into the text index, one after the other in the background: those that were just added, and
 * those that were in the library before Carrel could read them. What is left to do is in the database, so it goes on
 * after a restart: a PDF is done when it has text, or a note of why it has none (services/text.ts says that).
 */
import type postgres from 'postgres';
import type { SystemCtx } from '../services/context.js';
import { withStoredFile } from '../services/storage.js';
import { NO_PDF_TEXT, type NoPdfText } from '../services/text.js';
import { log } from '../lib/log.js';
import { insertSegments } from './import.js';
import { PARSE_LIMITS, parseFile, TooBigError } from './parse.js';
import { fillPdfCovers } from './pdf-cover-fill.js';
import type { PdfText } from './pdf-text.js';

/** Between tries, when it wasn't the PDF itself: the bucket can't be reached, or its file is missing. */
const PAUSE = 3600_000;

/** For one PDF. An ebook that is being added waits for it, so it's less than others get. */
const LONGEST = 60_000;

const toRead = (ctx: SystemCtx) => ctx.sql`
  e.format = 'pdf' and not exists (select 1 from text_segments s where s.edition_id = e.id)
    and not exists (select 1 from settings n where n.key = ${NO_PDF_TEXT} and n.value ? e.id::text)`;

async function readOne(ctx: SystemCtx, id: string, fileId: string, size: number): Promise<void> {
  const read = async (file: string): Promise<PdfText | { problem: NoPdfText }> =>
    parseFile('pdfText', file, { ...PARSE_LIMITS, ms: LONGEST }).catch((e) => {
      if (e instanceof TooBigError) return { problem: 'too_big' };
      throw e;
    });
  const found: PdfText | { problem: NoPdfText } =
    size > PARSE_LIMITS.pdf ? { problem: 'too_big' } : await withStoredFile(ctx, fileId, read);
  await ctx.sql.begin(async (tx) => {
    const sql = tx as unknown as postgres.Sql;
    // It can have been removed meanwhile, or read by another worker. (Only a question asked after the wait for the
    // edition sees what that worker saved.)
    await sql`select 1 from editions where id = ${id}::uuid for update`;
    const [still] = await sql`
      select 1 from editions e where e.id = ${id}::uuid and ${toRead({ ...ctx, sql })}`;
    if (!still) return;
    if ('problem' in found)
      await sql`insert into settings (key, value, updated_at)
        values (${NO_PDF_TEXT}, ${sql.json({ [id]: found.problem })}, now())
        on conflict (key) do update set value = settings.value || excluded.value, updated_at = now()`;
    else {
      await insertSegments(sql, id, found.segments);
      // The readers count the pages the same way, and say by them how far someone has got.
      await sql`update editions set page_count = ${found.pageCount} where id = ${id}::uuid`;
    }
  });
  log.info('read the text of a PDF', {
    editionId: id,
    ...('problem' in found
      ? { problem: found.problem }
      : { pages: found.pageCount, paragraphs: found.segments.length }),
  });
}

/** Read every PDF that is left, the newest first. `later`: those that failed, and when to try again. */
export async function readPdfs(
  ctx: SystemCtx,
  opts: { stopped?: () => boolean; later?: Map<string, number> } = {},
): Promise<void> {
  const { stopped, later = new Map<string, number>() } = opts;
  while (!stopped?.()) {
    const waiting = [...later].filter(([, at]) => at > Date.now()).map(([id]) => id);
    const [next] = await ctx.sql<{ id: string; file_id: string; size: string }[]>`
      select e.id, f.id as file_id, f.size_bytes as size from editions e
      join books b on b.id = e.book_id and b.deleted_at is null
      join files f on f.edition_id = e.id and f.replaced_at is null
      where ${toRead(ctx)} and not e.id = any(${waiting}::uuid[])
      order by e.created_at desc, e.id, f.track_index limit 1`;
    if (!next) return;
    try {
      await readOne(ctx, next.id, next.file_id, Number(next.size));
    } catch (e) {
      if (stopped?.()) return;
      later.set(next.id, Date.now() + PAUSE);
      log.warn('could not get at a PDF to read its text', {
        editionId: next.id,
        error: String(e),
      });
    }
  }
}

/** Keeps at it: `now` looks for new ones right away. */
export function startPdfReading(ctx: SystemCtx): { now: () => void; stop: () => void } {
  let stopped = false;
  let busy = false;
  const later = new Map<string, number>();
  const now = () => {
    if (busy || stopped) return;
    busy = true;
    readPdfs(ctx, { stopped: () => stopped, later })
      .catch((e) => stopped || log.warn('reading PDFs failed', { error: String(e) }))
      .finally(() => (busy = false));
  };
  let filling = false;
  const fill = () => {
    if (filling || stopped) return;
    filling = true;
    fillPdfCovers(ctx, () => stopped)
      .catch(() => stopped || log.warn('filling PDF covers failed'))
      .finally(() => (filling = false));
  };
  now();
  fill();
  const coverTimer = setInterval(fill, 3600_000);
  const timer = setInterval(now, 60_000);
  return {
    now,
    stop: () => {
      stopped = true;
      clearInterval(timer);
      clearInterval(coverTimer);
    },
  };
}
