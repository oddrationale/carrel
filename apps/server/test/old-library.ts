/**
 * For tests of updates: a server as it was before books had owners (migrations 0011 to 0013), with something
 * in every table that a family's library fills. Everyone and everything in it is made up.
 */
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type postgres from 'postgres';
import { runMigrations } from '../src/db/index.js';

/** Put a copy of the migrations up to number `last` in `dir`, a new folder. */
export function migrationsUpTo(migrationsDir: string, last: number, dir: string): void {
  cpSync(migrationsDir, dir, { recursive: true });
  const file = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(file, 'utf8')) as { entries: { idx: number }[] };
  journal.entries = journal.entries.filter((e) => e.idx <= last);
  writeFileSync(file, JSON.stringify(journal));
}

/** Bring an empty database to where migration `last` left it. `dir` is a new folder to work in. */
export async function migrateUpTo(url: string, migrationsDir: string, last: number, dir: string) {
  migrationsUpTo(migrationsDir, last, dir);
  await runMigrations(url, dir);
}

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const OLD = {
  /** The account that set the server up, and one made later, by hand. */
  first: uuid(900),
  later: uuid(100),
  /** With an ebook, two audiobooks, places, cards, notes and a shelf */
  whale: uuid(1),
  /** With one ebook; its deck is empty */
  island: uuid(2),
  /** In the trash */
  lost: uuid(3),
  ebook: uuid(11),
  audiobook: uuid(12),
  narrated: uuid(13),
  islandEbook: uuid(14),
  deck: uuid(21),
};

export async function fillOldLibrary(sql: postgres.Sql): Promise<void> {
  const o = OLD;
  const at = (day: number) => new Date(Date.UTC(2026, 9, day, 20, 15));
  // The later account comes first in every order but the one that counts.
  await sql`insert into users (id, name, email, password_hash, created_at) values
    (${o.later}, 'Ada', 'ada@example.test', 'x', ${at(9)}), (${o.first}, 'Queequeg', 'queequeg@example.test', 'x', ${at(1)})`;
  for (const u of [o.first, o.later]) {
    await sql`insert into sessions (user_id, token_hash, device_name, kind) values (${u}, ${`session ${u}`}, 'Phone', 'device')`;
    await sql`insert into access_tokens (id, user_id, name, token_hash, hint, scope)
      values (${u}, ${u}, 'Agent', ${`token ${u}`}, 'abcd', 'write')`;
  }

  await sql`insert into sources (id, path, kind, label, last_scan_at) values
    (${uuid(31)}, 'calibre', 'calibre', 'Ebooks', ${at(2)}), (${uuid(32)}, 'audio', 'libation', 'Audiobooks', null)`;
  await sql`insert into authors (id, name, sort_name, norm_name) values
    (${uuid(41)}, 'Herman Melville', 'Melville, Herman', 'herman melville'),
    (${uuid(42)}, 'R. L. Stevenson', 'Stevenson, R. L.', 'r l stevenson')`;
  await sql`insert into books (id, title, sort_title, norm_title, norm_author, year, description, series_name, series_index,
      identifiers, tags, folder, cover_path, cover_sm_path, cover_aspect, cover_from, cover_color, created_at, deleted_at) values
    (${o.whale}, 'The Whale', 'Whale, The', 'whale', 'melville', 1851, 'A long trip.', 'Seas', 1.5, '{"isbn": "1"}', '{sea,long}',
      'Melville/The Whale', 'cover.jpg', 'cover-sm.jpg', 0.66, 'ebook', '#123456', ${at(2)}, null),
    (${o.island}, 'An Island', 'Island, An', 'island', 'stevenson', null, null, null, null, '{}', '{}',
      'Stevenson/An Island', null, null, null, null, '#654321', ${at(3)}, null),
    (${o.lost}, 'Lost', 'Lost', 'lost', 'stevenson', null, null, null, null, '{}', '{}', 'Stevenson/Lost', null, null, null,
      null, '#333', ${at(4)}, ${at(5)})`;
  await sql`insert into book_authors (book_id, author_id) values
    (${o.whale}, ${uuid(41)}), (${o.island}, ${uuid(42)}), (${o.lost}, ${uuid(42)})`;

  const chapters = sql.json([
    { index: 0, title: 'Loomings', startMs: 0, endMs: 60_000 },
    { index: 1, title: 'The Carpet-Bag', startMs: 60_000, endMs: 90_000 },
  ]);
  await sql`insert into editions (id, book_id, kind, format, title, narrators, duration_ms, size_bytes, chapters, source_id,
      provenance, source_edition_id, extent, was_book, content_hash) values
    (${o.ebook}, ${o.whale}, 'ebook', 'epub', 'The Whale', '{}', null, 1000, '[]', ${uuid(31)}, '{"madeBy": "import"}', null, 'full', null, 'h1'),
    (${o.audiobook}, ${o.whale}, 'audiobook', 'm4b', 'The Whale', '{Pip}', 90000, 5000, ${chapters}, ${uuid(32)}, '{"madeBy": "import"}',
      null, 'full', '{"title": "Whale, read aloud", "authors": ["Herman Melville"], "identifiers": {}, "tags": []}', 'h2'),
    (${o.narrated}, ${o.whale}, 'audiobook', 'mp3', 'The Whale, narrated', '{}', 80000, 4000, ${chapters}, null,
      '{"madeBy": "librarian", "model": "m", "costUsd": 2.5}', ${o.ebook}, 'full', null, 'h3'),
    (${o.islandEbook}, ${o.island}, 'ebook', 'epub', 'An Island', '{}', null, 900, '[]', ${uuid(31)}, null, null, 'full', null, 'h4'),
    (${uuid(15)}, ${o.lost}, 'ebook', 'pdf', 'Lost', '{}', null, 800, '[]', ${uuid(31)}, null, null, 'full', null, 'h5')`;
  // Which ones open: the narrated audiobook, by choice. The ebook is Carrel's pick.
  await sql`update books set preferred_audiobook_id = ${o.narrated} where id = ${o.whale}`;
  await sql`update books set preferred_ebook_id = ${o.islandEbook} where id = ${o.island}`;
  for (const [e, name, key] of [
    [o.ebook, 'whale.epub', null],
    [o.audiobook, 'whale.m4b', 'library/whale.m4b'],
    [o.narrated, 'narrated.mp3', null],
    [o.islandEbook, 'island.epub', null],
    [uuid(15), 'lost.pdf', null],
  ] as const) {
    await sql`insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, object_key)
      values (${e}, ${name}, ${name}, 1000, 'application/octet-stream', ${`sha ${name}`}, ${key})`;
    await sql`insert into source_files (path, source_id, size_bytes, mtime_ms, sha256, status, edition_id)
      values (${`/sources/${name}`}, ${uuid(31)}, 1000, 1.5, ${`sha ${name}`}, 'imported', ${e})`;
  }
  await sql`insert into text_segments (edition_id, spine_index, spine_href, para, chapter_label, text) values
    (${o.ebook}, 0, 'c1.xhtml', 0, 'Loomings', 'The sea was grey.'), (${o.islandEbook}, 0, 'c1.xhtml', 0, 'One', 'A grey map.')`;

  await sql`insert into progress (edition_id, locator, fraction, label, updated_at, device) values
    (${o.ebook}, ${sql.json({ editionId: o.ebook, href: 'c1.xhtml', fraction: 0.31 })}, 0.31, 'Loomings', ${at(10)}, 'Phone'),
    (${o.audiobook}, ${sql.json({ editionId: o.audiobook, audioMs: 45_000 })}, 0.5, 'Loomings', ${at(11)}, null),
    (${uuid(15)}, ${sql.json({ editionId: uuid(15), fraction: 0.9 })}, 0.9, 'Page 9', ${at(4)}, 'Tablet')`;
  await sql`insert into shelves (id, name) values (${uuid(51)}, 'Sea stories'), (${uuid(52)}, 'Empty')`;
  await sql`insert into shelf_books (shelf_id, book_id) values (${uuid(51)}, ${o.whale}), (${uuid(51)}, ${o.lost})`;

  // Cards in every state, one put aside, and a review taken back.
  await sql`insert into decks (id, book_id) values (${o.deck}, ${o.whale}), (${uuid(22)}, ${o.island}), (${uuid(23)}, ${o.lost})`;
  for (const [i, c] of [
    { state: 0, reps: 0, suspended: false },
    { state: 1, reps: 1, suspended: false },
    { state: 2, reps: 6, suspended: false },
    { state: 3, reps: 9, suspended: false },
    { state: 2, reps: 4, suspended: true },
  ].entries())
    await sql`insert into cards (id, deck_id, book_id, question, answer, suspended, state, due, stability, difficulty,
        scheduled_days, reps, lapses, last_review)
      values (${uuid(60 + i)}, ${o.deck}, ${o.whale}, ${`Question ${i}?`}, 'Answer', ${c.suspended}, ${c.state}, ${at(12 + i)},
        ${c.reps * 1.7}, ${c.reps ? 5.3 : 0}, ${c.reps}, ${c.reps}, ${c.state === 3 ? 1 : 0}, ${c.reps ? at(9 + i) : null})`;
  await sql`insert into card_reviews (id, card_id, kind, rating, state_before, prev, voids_id, duration_ms, reviewed_at) values
    (1, ${uuid(61)}, 'review', 3, 0, '{"state": 0}', null, 1500, ${at(10)}),
    (2, ${uuid(62)}, 'review', 1, 2, '{"state": 2}', null, 2500, ${at(11)}),
    (3, ${uuid(62)}, 'void', null, null, null, 2, 0, ${at(11)}),
    (4, ${uuid(62)}, 'review', 4, 2, '{"state": 2}', null, 900, ${at(11)})`;
  await sql`select setval('card_reviews_id_seq', 4)`;

  await sql`insert into needs_look (book_id, candidate_book_id, edition_id, kind, title, reason, source_label, source_path, action, status) values
    (${o.whale}, null, ${o.narrated}, 'duplicate', 'The Whale', 'Looks like a second copy', 'Audiobooks', '/sources/x.m4b', 'merge', 'open'),
    (${o.island}, ${o.whale}, null, 'uncertain_match', 'An Island', 'Might be the same', 'Ebooks', null, 'merge', 'dismissed'),
    (null, null, null, 'unreadable', 'bad.epub', 'Couldn’t open this file', 'Ebooks', '/sources/bad.epub', 'dismiss', 'open')`;

  for (const [id, kind, sources] of [
    [uuid(71), 'summary', [o.ebook]],
    [uuid(72), 'transcript', [o.audiobook]],
    [uuid(73), 'read_along', [o.audiobook, o.ebook]],
  ] as const) {
    await sql`insert into derived_items (id, book_id, kind, title, scope, sources, reaches)
      values (${id}, ${o.whale}, ${kind}, ${kind}, ${sql.json(kind === 'summary' ? {} : { editionId: o.audiobook })}, ${[...sources]}::uuid[], 0.2)`;
    for (const version of kind === 'summary' ? [1, 2] : [1])
      await sql`insert into derived_versions (item_id, version, provenance, format, body, size_bytes)
        values (${id}, ${version}, '{"madeBy": "librarian", "agent": "Agent"}', ${kind === 'summary' ? 'markdown' : 'json'},
          ${kind === 'summary' ? 'It’s about a whale.' : kind === 'transcript' ? '{"segments":[]}' : '{"granularity":"phrase","coverage":1,"spans":[]}'}, 10)`;
  }

  await sql`insert into jobs (kind, status, label, book_id, user_id, payload) values
    ('scan', 'done', 'Added 2 items', null, null, '{"key": "all"}'),
    ('import', 'done', 'Adding narrated.mp3', ${o.whale}, ${o.first}, '{"work": {}}')`;
  await sql`insert into backups (kind, status, file_name, user_id) values ('daily', 'done', 'a.dump', null), ('manual', 'done', 'b.dump', ${o.first})`;
  await sql`insert into token_activity (user_id, token_id, token_name, tool, summary, book_id)
    values (${o.first}, ${o.first}, 'Agent', 'save_notes', 'Saved notes', ${o.whale})`;
  await sql`insert into settings (key, value, updated_at) values
    ('newCardsPerDay', '30', ${at(6)}), ('theme', '"dark"', ${at(7)}), ('audioDetailsCorrected', 'true', ${at(8)})`;
}

/** Every row of every table, by table, without these columns. */
export async function allRows(
  sql: postgres.Sql,
  without: (table: string) => string[] = () => [],
): Promise<Record<string, unknown[]>> {
  const tables = await sql<{ name: string }[]>`
    select table_name as name from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`;
  const out: Record<string, unknown[]> = {};
  for (const { name } of tables)
    out[name] = (
      await sql<{ row: unknown }[]>`
        select to_jsonb(t) - ${without(name)}::text[] as row from ${sql(name)} t order by to_jsonb(t)::text`
    )
      .map((r) => r.row)
      .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  return out;
}
