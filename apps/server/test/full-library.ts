/**
 * For tests of who may do what: a library with one of everything, that belongs to whoever runs the server.
 * Every text in it has MARK in it, so an answer that gives any of it away is easy to find.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, vi } from 'vite-plus/test';
import type { AppCtx, PersonCtx } from '../src/services/context.js';
import { putTranscript, createDerived, putAlignment } from '../src/services/derived.js';
import { putProgress } from '../src/services/progress.js';
import { patchSettings } from '../src/services/settings.js';
import { createCard, reviewCard } from '../src/services/study.js';
import { recordActivity } from '../src/services/tokens.js';
import { receiveUpload, uploadDirOf } from '../src/services/uploads.js';

export const MARK = 'Zanzibar';

export interface FullLibrary {
  book: string;
  /** Another one, to move or put on a shelf */
  other: string;
  trashed: string;
  author: string;
  ebook: string;
  audiobook: string;
  /** One more edition of the first book */
  extra: string;
  ebookFile: string;
  shelf: string;
  deck: string;
  card: string;
  notes: string;
  source: string;
  job: string;
  look: string;
  backup: string;
  /** Uploads: an audio file, and JSON for notes, read-along and a transcript */
  audio: string;
  text: string;
  spans: string;
  lines: string;
}

let mp3: Buffer | undefined;
function sound(dir: string): Buffer {
  if (!mp3) {
    const file = path.join(dir, 'sound.mp3');
    const tone = 'sine=frequency=440:duration=1';
    const tags = ['-metadata', `album=${MARK} by ear`, '-metadata', `artist=${MARK} Reader`];
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', tone, ...tags, file]);
    mp3 = readFileSync(file);
  }
  return mp3;
}

/**
 * An audiobook that someone adds to a book of another's, with a transcript and read-along of its own. (There is no
 * way to do this in the app yet, so the edition goes straight into the database. Only its adder sees it.)
 */
export async function addNarration(
  ctx: PersonCtx,
  to: { book: string; ebook: string },
  mark: string,
): Promise<{ edition: string; transcript: string; readAlong: string }> {
  const { sql } = ctx;
  const [e] = await sql<{ id: string }[]>`
    insert into editions (book_id, added_by, kind, format, title, content_hash, duration_ms, chapters, narrators)
    values (${to.book}::uuid, ${ctx.viewer.userId}::uuid, 'audiobook', 'mp3', ${`${mark} reads`}, ${mark}, 60000,
      ${sql.json([{ index: 0, title: `${mark} 1`, startMs: 0, endMs: 60_000 }] as never)}, ${[mark]}) returning id`;
  await sql`insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, duration_ms, start_ms)
    values (${e!.id}::uuid, ${`${mark}.mp3`}, ${`${mark}.mp3`}, 9, 'audio/mpeg', ${mark}, 60000, 0)`;
  const provenance = { madeBy: 'librarian' as const, agent: `${mark} agent` };
  const transcript = await putTranscript(ctx, e!.id, {
    segments: [{ startMs: 0, endMs: 5000, text: `Whispered by ${mark}` }],
    provenance,
  });
  const readAlong = await putAlignment(ctx, e!.id, {
    ebookEditionId: to.ebook,
    granularity: 'phrase',
    coverage: 0.5,
    spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 5000 }],
    provenance,
  });
  return { edition: e!.id, transcript: transcript.id, readAlong: readAlong.id };
}

/** Empty these tables, and those that hang on them. */
async function truncate(app: AppCtx, tables: string[]): Promise<void> {
  // A request may still be writing down when a token was last used, after its answer. Let it finish.
  await vi.waitFor(async () => {
    const [busy] = await app.sql`select 1 from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle'`;
    expect(busy).toBeUndefined();
  });
  // What a request leaves running after its answer (writing book.json, say) reads several tables one
  // query at a time, and can still cross this. Postgres then stops one of the two: when it's this, try again.
  for (let tries = 1; ; tries++) {
    try {
      await app.sql`truncate ${app.sql(tables)} cascade`;
      return;
    } catch (e) {
      if ((e as { code?: string }).code !== '40P01' || tries >= 10) throw e;
    }
  }
}

const LIBRARY = [
  'books',
  'authors',
  'shelves',
  'settings',
  'user_settings',
  'user_books',
  'needs_look',
  'sources',
  'source_files',
  'jobs',
  'backups',
  'token_activity',
];

/** Empty the library and all that goes with it. People stay, signed in and with their agents. */
export async function emptyLibrary(app: AppCtx): Promise<void> {
  await truncate(app, LIBRARY);
  for (const dir of [app.config.libraryDir, app.config.backupDir, uploadDirOf(app)])
    rmSync(dir, { recursive: true, force: true });
}

/** Empty the server of everything but its people. */
export async function emptyServer(app: AppCtx): Promise<void> {
  await truncate(app, [...LIBRARY, 'sessions', 'access_tokens']);
  for (const dir of [app.config.libraryDir, app.config.backupDir, uploadDirOf(app)])
    rmSync(dir, { recursive: true, force: true });
}

export async function fillLibrary(
  ctx: PersonCtx,
  agent: { tokenId: string; tokenName: string },
): Promise<FullLibrary> {
  const { sql, config } = ctx;
  const me = ctx.viewer.userId;
  const one = async (q: PromiseLike<readonly { id: string }[]>) => (await q)[0]!.id;
  const insertBook = async (title: string, deleted = false) => {
    const folder = `${MARK} Author/${title}`;
    mkdirSync(path.join(config.libraryDir, folder), { recursive: true });
    writeFileSync(path.join(config.libraryDir, folder, 'cover.jpg'), `${MARK} cover`);
    return one(sql`
      insert into books (owner_id, title, sort_title, norm_title, norm_author, folder, cover_color, cover_path, description, deleted_at)
      values (${me}::uuid, ${title}, ${title}, ${title.toLowerCase()}, 'author', ${folder}, '#333', 'cover.jpg', ${`${MARK} is far`},
        ${deleted ? new Date() : null}) returning id`);
  };
  const insertEdition = async (bookId: string, title: string, kind: 'ebook' | 'audiobook') => {
    const audio = kind === 'audiobook';
    const id = await one(sql`
      insert into editions (book_id, kind, format, title, content_hash, duration_ms, toc, chapters, narrators)
      values (${bookId}::uuid, ${kind}, ${audio ? 'mp3' : 'epub'}, ${title}, ${`${bookId} ${title}`}, ${audio ? 60_000 : null},
        ${sql.json([{ label: `${MARK} 1`, href: 'c1.xhtml', level: 0 }] as never)},
        ${sql.json((audio ? [{ index: 0, title: `${MARK} 1`, startMs: 0, endMs: 60_000 }] : []) as never)},
        ${audio ? [`${MARK} Reader`] : []}) returning id`);
    const name = `${title}.${audio ? 'mp3' : 'epub'}`;
    const [b] = await sql<
      { folder: string }[]
    >`select folder from books where id = ${bookId}::uuid`;
    const bytes = Buffer.from(`${MARK}: ${name}`);
    writeFileSync(path.join(config.libraryDir, b!.folder, name), bytes);
    const file = await one(sql`
      insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, duration_ms, start_ms)
      values (${id}::uuid, ${name}, ${name}, ${bytes.length}, ${audio ? 'audio/mpeg' : 'application/epub+zip'},
        ${createHash('sha256').update(bytes).digest('hex')}, ${audio ? 60_000 : null}, 0) returning id`);
    if (!audio)
      await sql`insert into text_segments (edition_id, spine_index, spine_href, para, chapter_label, text)
        values (${id}::uuid, 0, 'c1.xhtml', 0, ${`${MARK} 1`}, ${`The road to ${MARK} is long.`}),
          (${id}::uuid, 0, 'c1.xhtml', 1, ${`${MARK} 1`}, ${`The road from ${MARK} is longer.`})`;
    return { id, file };
  };

  const book = await insertBook(`${MARK} Nights`);
  const other = await insertBook(`${MARK} Days`);
  const trashed = await insertBook(`${MARK} Lost`, true);
  const author = await one(sql`
    insert into authors (name, sort_name, norm_name) values (${`${MARK} Author`}, 'Author', 'author') returning id`);
  for (const b of [book, other, trashed])
    await sql`insert into book_authors (book_id, author_id) values (${b}::uuid, ${author}::uuid)`;
  const ebook = await insertEdition(book, `${MARK} Nights`, 'ebook');
  const audiobook = await insertEdition(book, `${MARK} Nights by ear`, 'audiobook');
  const extra = await insertEdition(book, `${MARK} Nights again`, 'ebook');
  await insertEdition(other, `${MARK} Days`, 'ebook');
  await insertEdition(trashed, `${MARK} Lost`, 'ebook');

  const provenance = { madeBy: 'librarian' as const, agent: `${MARK} agent` };
  const notes = await createDerived(ctx, book, {
    kind: 'summary',
    title: `${MARK} in short`,
    format: 'markdown',
    body: `All about ${MARK}.`,
    provenance,
  });
  await putAlignment(ctx, audiobook.id, {
    ebookEditionId: ebook.id,
    granularity: 'paragraph',
    coverage: 1,
    spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 5000 }],
    provenance,
  });
  await putTranscript(ctx, audiobook.id, {
    segments: [{ startMs: 0, endMs: 5000, text: `Heard in ${MARK}` }],
    provenance,
  });
  for (const e of [ebook.id, audiobook.id])
    await putProgress(ctx, e, {
      locator: { editionId: e, fraction: 0.4, audioMs: 24_000 },
      fraction: 0.4,
      label: `${MARK} 1`,
      clientUpdatedAt: new Date().toISOString(),
    });
  const shelf = await one(
    sql`insert into shelves (user_id, name) values (${me}::uuid, ${`${MARK} shelf`}) returning id`,
  );
  await sql`insert into shelf_books (shelf_id, book_id) values (${shelf}::uuid, ${book}::uuid)`;
  const card = await createCard(ctx, {
    bookId: book,
    question: `Where is ${MARK}?`,
    answer: `In ${MARK}`,
  });
  const reviewed = await createCard(ctx, { bookId: book, question: `${MARK}?`, answer: MARK });
  await reviewCard(ctx, reviewed.id, 'good', 1000);
  const [deck] = await sql<{ id: string }[]>`select id from decks where book_id = ${book}::uuid`;
  await patchSettings(ctx, { newCardsPerDay: 10, theme: 'dark' });

  const source = await one(sql`
    insert into sources (user_id, path, label) values (${me}::uuid, ${`${MARK} folder`}, ${`${MARK} folder`}) returning id`);
  mkdirSync(path.join(config.sourcesDir, `${MARK} new`), { recursive: true });
  const job = await one(sql`
    insert into jobs (kind, status, label, user_id) values ('import', 'queued', ${`Adding ${MARK}`},
      ${ctx.viewer.userId}::uuid) returning id`);
  // (One the server started itself, for nobody.)
  await sql`insert into jobs (kind, status, label) values ('scan', 'done', ${`Scanning ${MARK}`})`;
  const look = await one(sql`
    insert into needs_look (user_id, book_id, kind, title, reason, source_label, action)
    values (${me}::uuid, ${other}::uuid, 'duplicate', ${`${MARK} Days`}, 'Looks like a second copy', ${`${MARK} folder`}, 'merge')
    returning id`);
  mkdirSync(config.backupDir, { recursive: true });
  writeFileSync(path.join(config.backupDir, 'made.dump'), `${MARK} dump`);
  const backup = await one(sql`
    insert into backups (kind, status, file_name, size_bytes) values ('daily', 'done', 'made.dump', 13) returning id`);
  await recordActivity(
    ctx,
    {
      ...agent,
      scope: 'write',
      lastClient: null,
      user: { id: '', name: '', email: '', role: 'owner' },
    },
    { tool: 'save_notes', summary: `Saved ${MARK}`, bookId: book },
  );

  const upload = async (name: string, bytes: Buffer | string) =>
    (await receiveUpload(ctx, name, new Blob([new Uint8Array(Buffer.from(bytes))]).stream())).id;
  return {
    book,
    other,
    trashed,
    author,
    ebook: ebook.id,
    audiobook: audiobook.id,
    extra: extra.id,
    ebookFile: ebook.file,
    shelf,
    deck: deck!.id,
    card: card.id,
    notes: notes.id,
    source,
    job,
    look,
    backup,
    audio: await upload(`${MARK} sung.mp3`, sound(config.workDir)),
    text: await upload(`${MARK}.md`, `More about ${MARK}`),
    spans: await upload(
      'spans.json',
      JSON.stringify({
        granularity: 'paragraph',
        coverage: 1,
        spans: [{ href: 'c1.xhtml', para: 1, startMs: 5000, endMs: 9000 }],
      }),
    ),
    lines: await upload(
      'lines.json',
      JSON.stringify({ segments: [{ startMs: 0, endMs: 900, text: `${MARK} again` }] }),
    ),
  };
}
