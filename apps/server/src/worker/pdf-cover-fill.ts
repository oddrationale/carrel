import { log } from '../lib/log.js';
import { fillsBook } from '../services/access.js';
import type { SystemCtx } from '../services/context.js';
import { writeBookJson } from '../services/library.js';
import { withStoredFile } from '../services/storage.js';
import { coverFromEdition } from './import.js';
import { PDF_COVER_LIMITS, readPdfCover } from './parse.js';

const FAILED = 'pdfsWithoutCover';
const ATTEMPTS = 3;

/** Fill missing covers in the background. Remember undrawable files and retry temporary failures up to three times. */
export async function fillPdfCovers(ctx: SystemCtx, stopped?: () => boolean): Promise<void> {
  const { sql } = ctx;
  const unavailable: string[] = [];
  while (!stopped?.()) {
    const [next] = await sql<
      { book_id: string; edition_id: string; file_id: string; size_bytes: string }[]
    >`
      select b.id as book_id, e.id as edition_id, f.id as file_id, f.size_bytes
      from books b join editions e on e.book_id = b.id
      join files f on f.edition_id = e.id and f.replaced_at is null
      where b.cover_path is null and b.deleted_at is null and e.format = 'pdf' and ${fillsBook(ctx, 'e')}
        and not f.id = any(${unavailable}::uuid[])
        and not exists (select 1 from settings where key = ${FAILED} and (
          value->>f.id::text in ('true', ${String(ATTEMPTS)})
        ))
      order by e.created_at desc, e.id, f.id limit 1`;
    if (!next) return;
    try {
      const pdfPage =
        Number(next.size_bytes) > PDF_COVER_LIMITS.pdf
          ? undefined
          : await withStoredFile(ctx, next.file_id, readPdfCover);
      if (stopped?.()) return;
      if (
        pdfPage &&
        (await coverFromEdition(
          ctx,
          next.book_id,
          next.edition_id,
          {
            ext: 'jpg',
            pdfPage,
          },
          'ebook',
        ))
      ) {
        await writeBookJson(ctx, next.book_id);
        continue;
      } else if (!pdfPage) {
        await sql`insert into settings (key, value, updated_at)
          values (${FAILED}, ${sql.json({ [next.file_id]: true })}, now())
          on conflict (key) do update set value = settings.value || excluded.value, updated_at = now()`;
        continue;
      }
    } catch {
      if (stopped?.()) return;
      const id = next.file_id;
      await sql`insert into settings (key, value, updated_at)
        values (${FAILED}, ${sql.json({ [id]: 1 })}, now())
        on conflict (key) do update set value = jsonb_set(settings.value, array[${id}::text],
          to_jsonb(least(${ATTEMPTS}::int, coalesce((settings.value->>${id}::text)::int, 0) + 1))), updated_at = now()
        where settings.value->${id}::text is distinct from 'true'::jsonb`;
      log.warn('could not fill a PDF cover', { editionId: next.edition_id });
    }
    // Storage or output may be unavailable, or the edition may have changed while it was read.
    unavailable.push(next.file_id);
  }
}
