/**
 * One-time correction of audiobook details. Imports before 2026-12-23 read a tag like
 * "Anna B. Carver, Miles Pennington" as "Last, First", left longer lists in one piece, and kept roles
 * ("- translator") as part of the name. This reads the tags again and corrects what still says exactly what
 * the old import wrote, so anything the owner or an agent has changed since is left alone.
 */
import type { SystemCtx } from '../services/context.js';
import { updateBook } from '../services/catalog.js';
import { updateEdition } from '../services/editions.js';
import { libraryBucket, storedFile } from '../services/storage.js';
import { cleanTitle } from '../lib/normalize.js';
import { log } from '../lib/log.js';
import { detailsFromTags } from './import.js';
import { ffprobe } from './media-tools.js';

const DONE = 'audioDetailsCorrected';

type Tags = Record<string, string | undefined>;

/** What the old import made of the same tags. */
export function oldDetailsFromTags(t: Tags) {
  const split = (s: string | undefined) =>
    (s ?? '')
      .split(/\s*(?:;|\/|&| and )\s*/i)
      .map((x) => x.trim())
      .filter((x) => x && !/^(librivox|unknown|various( artists)?|audiobook)$/i.test(x));
  const flip = (name: string) => {
    const s = name.replace(/\s+/g, ' ');
    const m = /^([^,]+),\s*([^,]+)$/.exec(s);
    return m && !/\b(jr|sr|ii|iii|iv)\.?$/i.test(m[2]!) ? `${m[2]} ${m[1]}` : s;
  };
  let authors = split(t.album_artist ?? t.artist ?? t.author ?? t.composer);
  if (!authors.length) authors = split(t.artist);
  const narrator =
    t.narrator ??
    t.performer ??
    /read by ([^.;\n]+)/i.exec(t.comment ?? t.description ?? '')?.[1] ??
    ((t.album_artist ?? t.artist ?? t.author) ? t.composer?.trim() : undefined);
  const title = t.album ?? t.title;
  return {
    title: title ? cleanTitle(title.replace(/\s+/g, ' ')) : undefined,
    authors: [...new Set(authors.map(flip))],
    narrators: split(narrator),
  };
}

const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => x.toLowerCase() === b[i]!.toLowerCase());

/** Names worth another look: lists, roles, publishers, phrases, and names long enough to be two people. */
const oddName = (n: string) =>
  /[,(“”]|\s[-–—]\s|great courses/i.test(n) || /^\p{Ll}/u.test(n) || n.split(/\s+/).length > 2;

async function readTags(ctx: SystemCtx, fileId: string): Promise<Tags | null> {
  const f = await storedFile(ctx, fileId);
  if (!f) return null;
  if (!f.objectKey) return (await ffprobe(f.abs)).tags;
  const bucket = libraryBucket(ctx);
  return bucket ? (await ffprobe(await bucket.signedUrl(f.objectKey))).tags : null;
}

export async function repairAudioDetails(ctx: SystemCtx): Promise<number> {
  const { sql } = ctx;
  const [mark] = await sql<{ value: unknown }[]>`select value from settings where key = ${DONE}`;
  if (mark?.value === true) return 0;
  const rows = await sql<
    {
      id: string;
      book_id: string;
      title: string;
      edition_title: string;
      narrators: string[];
      authors: string[];
      file_id: string;
      identifiers: Record<string, string> | null;
    }[]
  >`
    select e.id, e.book_id, b.title, e.title as edition_title, e.narrators, b.identifiers,
      array(select a.name from book_authors ba join authors a on a.id = ba.author_id
        where ba.book_id = b.id order by ba.position) as authors,
      (select f.id from files f where f.edition_id = e.id and f.replaced_at is null
        order by f.track_index, f.name limit 1) as file_id
    from editions e join books b on b.id = e.book_id
    where e.kind = 'audiobook' and b.deleted_at is null and coalesce(e.provenance->>'madeBy', 'import') = 'import'
    order by b.created_at`;
  let changed = 0;
  let unread = 0;
  for (const r of rows) {
    if (!r.file_id) continue;
    if (![...r.authors, ...r.narrators].some(oddName) && !/https?:\/\//i.test(r.title)) continue;
    try {
      const tags = await readTags(ctx, r.file_id);
      if (!tags) continue;
      const was = oldDetailsFromTags(tags);
      const now = detailsFromTags(tags, { audible: !!r.identifiers?.asin });
      const title =
        now.title && was.title === r.title && /https?:\/\//i.test(r.title)
          ? cleanTitle(now.title.replace(/\s+/g, ' '))
          : undefined;
      const authors =
        now.authors.length && same(was.authors, r.authors) && !same(now.authors, r.authors)
          ? now.authors
          : undefined;
      const narrators =
        now.narrators.length &&
        same(was.narrators, r.narrators) &&
        !same(now.narrators, r.narrators)
          ? now.narrators
          : undefined;
      if (title || authors)
        await updateBook(ctx, r.book_id, {
          ...(title ? { title } : {}),
          ...(authors ? { authors } : {}),
        });
      if (narrators || (title && r.edition_title === r.title))
        await updateEdition(ctx, r.id, {
          ...(narrators ? { narrators } : {}),
          ...(title && r.edition_title === r.title ? { title } : {}),
        });
      if (title || authors || narrators) {
        changed++;
        log.info('audiobook details corrected', { bookId: r.book_id, title, authors, narrators });
      }
    } catch (e) {
      unread++;
      log.warn('could not read an audiobook’s tags', { bookId: r.book_id, error: String(e) });
    }
  }
  // Files that couldn't be read (the bucket was unreachable) get another try at the next starts.
  const tries = Number(mark?.value ?? 0) + 1;
  await sql`insert into settings (key, value, updated_at)
    values (${DONE}, ${sql.json(!unread || tries >= 3 ? true : tries)}, now())
    on conflict (key) do update set value = excluded.value, updated_at = now()`;
  log.info('audiobook details checked', { books: rows.length, changed, unread });
  return changed;
}
