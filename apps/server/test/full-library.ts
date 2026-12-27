/**
 * For tests of who may do what: a library with one of everything, for whoever it's filled for. Every text in
 * it has its mark in it, so an answer that gives any of it away is easy to find.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, vi } from 'vite-plus/test';
import type { AppCtx, PersonCtx } from '../src/services/context.js';
import { putTranscript, createDerived, putAlignment } from '../src/services/derived.js';
import { saveView } from '../src/services/views.js';
import { putProgress } from '../src/services/progress.js';
import { patchSettings } from '../src/services/settings.js';
import { createCard, reviewCard } from '../src/services/study.js';
import { recordActivity } from '../src/services/tokens.js';
import { receiveUpload, uploadDirOf } from '../src/services/uploads.js';

/** In everything of the owner's, unless a test says otherwise. */
export const MARK = 'Zanzibar';

export interface FullLibrary {
  mark: string;
  /** Whose it is */
  person: string;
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
  /** A saved view of the shelf */
  view: string;
  deck: string;
  card: string;
  notes: string;
  source: string;
  job: string;
  look: string;
  backup: string;
  /** A problem they reported, with a screenshot */
  report: string;
  /** Another device they are signed in on */
  device: string;
  /** Someone being invited to the server (which is the server's, not theirs) */
  invitation: string;
  /** Uploads: an audio file, and JSON for notes, read-along and a transcript */
  audio: string;
  text: string;
  spans: string;
  lines: string;
}

const sounds = new Map<string, Buffer>();
export function sound(dir: string, mark: string): Buffer {
  let mp3 = sounds.get(mark);
  if (!mp3) {
    const file = path.join(dir, 'sound.mp3');
    const tone = 'sine=frequency=440:duration=1';
    const tags = ['-metadata', `album=${mark} by ear`, '-metadata', `artist=${mark} Reader`];
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', tone, ...tags, file]);
    mp3 = readFileSync(file);
    sounds.set(mark, mp3);
  }
  return mp3;
}

/**
 * An audiobook that someone adds to a book of another's, with a transcript and read-along of its own.
 * (Straight into the database, without a file. Only its adder sees it. For real files see added-world.ts.)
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
  await vi.waitFor(
    async () => {
      const [busy] = await app.sql`select 1 from pg_stat_activity
        where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle'`;
      expect(busy).toBeUndefined();
    },
    { interval: 5 },
  );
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
  'removed_folders',
  'problem_reports',
];

/** Empty the library and all that goes with it. People stay, signed in and with their agents. */
export async function emptyLibrary(app: AppCtx): Promise<void> {
  await truncate(app, LIBRARY);
  // A file may still be being written (ENOTEMPTY), so retry.
  for (const dir of [app.config.libraryDir, app.config.backupDir, uploadDirOf(app)])
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

/** Empty the server of everything but its people. */
export async function emptyServer(app: AppCtx): Promise<void> {
  await truncate(app, [...LIBRARY, 'sessions', 'access_tokens', 'sign_in_codes']);
  // A file may still be being written (ENOTEMPTY), so retry.
  for (const dir of [app.config.libraryDir, app.config.backupDir, uploadDirOf(app)])
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

export async function fillLibrary(
  ctx: PersonCtx,
  agent: { tokenId: string; tokenName: string },
  mark = MARK,
): Promise<FullLibrary> {
  const { sql, config } = ctx;
  const me = ctx.viewer.userId;
  const norm = `${mark.toLowerCase()} author`;
  const one = async (q: PromiseLike<readonly { id: string }[]>) => (await q)[0]!.id;
  const insertBook = async (title: string, deleted = false) => {
    const folder = `${mark} Author/${title}`;
    mkdirSync(path.join(config.libraryDir, folder), { recursive: true });
    writeFileSync(path.join(config.libraryDir, folder, 'cover.jpg'), `${mark} cover`);
    return one(sql`
      insert into books (owner_id, title, sort_title, norm_title, norm_author, folder, cover_color, cover_path, description, series_name, series_index, deleted_at)
      values (${me}::uuid, ${title}, ${title}, ${title.toLowerCase()}, ${norm}, ${folder}, '#333', 'cover.jpg', ${`${mark} is far`}, ${`${mark} Saga`}, 1,
        ${deleted ? new Date() : null}) returning id`);
  };
  const insertEdition = async (bookId: string, title: string, kind: 'ebook' | 'audiobook') => {
    const audio = kind === 'audiobook';
    const id = await one(sql`
      insert into editions (book_id, kind, format, title, content_hash, duration_ms, toc, chapters, narrators)
      values (${bookId}::uuid, ${kind}, ${audio ? 'mp3' : 'epub'}, ${title}, ${`${bookId} ${title}`}, ${audio ? 60_000 : null},
        ${sql.json([{ label: `${mark} 1`, href: 'c1.xhtml', level: 0 }] as never)},
        ${sql.json((audio ? [{ index: 0, title: `${mark} 1`, startMs: 0, endMs: 60_000 }] : []) as never)},
        ${audio ? [`${mark} Reader`] : []}) returning id`);
    const name = `${title}.${audio ? 'mp3' : 'epub'}`;
    const [b] = await sql<
      { folder: string }[]
    >`select folder from books where id = ${bookId}::uuid`;
    const bytes = Buffer.from(`${mark}: ${name}`);
    writeFileSync(path.join(config.libraryDir, b!.folder, name), bytes);
    const file = await one(sql`
      insert into files (edition_id, name, rel_path, size_bytes, mime, sha256, duration_ms, start_ms)
      values (${id}::uuid, ${name}, ${name}, ${bytes.length}, ${audio ? 'audio/mpeg' : 'application/epub+zip'},
        ${createHash('sha256').update(bytes).digest('hex')}, ${audio ? 60_000 : null}, 0) returning id`);
    if (!audio)
      await sql`insert into text_segments (edition_id, spine_index, spine_href, para, chapter_label, text)
        values (${id}::uuid, 0, 'c1.xhtml', 0, ${`${mark} 1`}, ${`The road to ${mark} is long.`}),
          (${id}::uuid, 0, 'c1.xhtml', 1, ${`${mark} 1`}, ${`The road from ${mark} is longer.`})`;
    return { id, file };
  };

  const book = await insertBook(`${mark} Nights`);
  const other = await insertBook(`${mark} Days`);
  const trashed = await insertBook(`${mark} Lost`, true);
  const author = await one(sql`
    insert into authors (name, sort_name, norm_name) values (${`${mark} Author`}, 'Author', ${norm}) returning id`);
  for (const b of [book, other, trashed])
    await sql`insert into book_authors (book_id, author_id) values (${b}::uuid, ${author}::uuid)`;
  const ebook = await insertEdition(book, `${mark} Nights`, 'ebook');
  const audiobook = await insertEdition(book, `${mark} Nights by ear`, 'audiobook');
  const extra = await insertEdition(book, `${mark} Nights again`, 'ebook');
  await insertEdition(other, `${mark} Days`, 'ebook');
  await insertEdition(trashed, `${mark} Lost`, 'ebook');

  const provenance = { madeBy: 'librarian' as const, agent: `${mark} agent` };
  const notes = await createDerived(ctx, book, {
    kind: 'summary',
    title: `${mark} in short`,
    format: 'markdown',
    body: `All about ${mark}.`,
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
    segments: [{ startMs: 0, endMs: 5000, text: `Heard in ${mark}` }],
    provenance,
  });
  // (A second apart: with two places of the same time, either could be the last.)
  for (const [i, e] of [ebook.id, audiobook.id].entries())
    await putProgress(ctx, e, {
      locator: { editionId: e, fraction: 0.4, audioMs: 24_000 },
      fraction: 0.4,
      label: `${mark} 1`,
      clientUpdatedAt: new Date(Date.now() - 1000 + i * 1000).toISOString(),
    });
  const shelf = await one(
    sql`insert into shelves (user_id, name) values (${me}::uuid, ${`${mark} shelf`}) returning id`,
  );
  await sql`insert into shelf_books (shelf_id, book_id) values (${shelf}::uuid, ${book}::uuid)`;
  const { id: view } = await saveView(ctx, { name: `${mark} view`, filters: { shelf } });
  const card = await createCard(ctx, {
    bookId: book,
    question: `Where is ${mark}?`,
    answer: `In ${mark}`,
  });
  const reviewed = await createCard(ctx, { bookId: book, question: `${mark}?`, answer: mark });
  await reviewCard(ctx, reviewed.id, 'good', 1000);
  const [deck] = await sql<{ id: string }[]>`select id from decks where book_id = ${book}::uuid`;
  await patchSettings(ctx, { newCardsPerDay: 10, theme: 'dark' });

  const source = await one(sql`
    insert into sources (user_id, path, label) values (${me}::uuid, ${`${mark} folder`}, ${`${mark} folder`}) returning id`);
  mkdirSync(path.join(config.sourcesDir, `${mark} new`), { recursive: true });
  const job = await one(sql`
    insert into jobs (kind, status, label, user_id) values ('import', 'queued', ${`Adding ${mark}`},
      ${ctx.viewer.userId}::uuid) returning id`);
  // (One the server started itself, for nobody: for whoever runs it.)
  if (ctx.viewer.role === 'owner')
    await sql`insert into jobs (kind, status, label) values ('scan', 'done', ${`Scanning ${mark}`})`;
  const look = await one(sql`
    insert into needs_look (user_id, book_id, kind, title, reason, source_label, action)
    values (${me}::uuid, ${other}::uuid, 'duplicate', ${`${mark} Days`}, 'Looks like a second copy', ${`${mark} folder`}, 'merge')
    returning id`);
  mkdirSync(config.backupDir, { recursive: true });
  const dump = `${mark}.dump`;
  writeFileSync(path.join(config.backupDir, dump), `${mark} dump`);
  const backup = await one(sql`
    insert into backups (kind, status, file_name, size_bytes) values ('daily', 'done', ${dump}, 13) returning id`);
  const report = await one(sql`
    insert into problem_reports
      (user_id, text, page, system, app_version, server_version, screenshot_type, screenshot)
    values (${me}::uuid, ${`${mark} stopped`}, 'Reader', ${`${mark} browser`}, '1.0.0', 'dev', 'image/png',
      ${Buffer.from(`${mark} picture`)})
    returning id`);
  const device = await one(sql`
    insert into sessions (user_id, token_hash, kind, device_name)
    values (${me}::uuid, ${`${mark} token`}, 'device', ${`${mark} phone`}) returning id`);
  const invitation = await one(sql`
    insert into sign_in_codes (kind, name, code_hash, expires_at)
    values ('invitation', ${`${mark} guest`}, ${`${mark} invitation`}, now() + interval '7 days') returning id`);
  await sql`insert into sign_in_codes (kind, user_id, code_hash, expires_at)
    values ('recovery', ${me}::uuid, ${`${mark} code`}, now() + interval '1 hour')`;
  await recordActivity(
    ctx,
    {
      ...agent,
      scope: 'write',
      lastClient: null,
      user: { id: '', name: '', email: '', role: 'owner' },
    },
    { tool: 'save_notes', summary: `Saved ${mark}`, bookId: book },
  );

  const upload = async (name: string, bytes: Buffer | string) =>
    (await receiveUpload(ctx, name, new Blob([new Uint8Array(Buffer.from(bytes))]).stream())).id;
  // (At the same time: tests fill hundreds of libraries, and each of these waits for the disk.)
  const [audio, text, spans, lines] = await Promise.all([
    upload(`${mark} sung.mp3`, sound(config.workDir, mark)),
    upload(`${mark}.md`, `More about ${mark}`),
    upload(
      'spans.json',
      JSON.stringify({
        granularity: 'paragraph',
        coverage: 1,
        spans: [{ href: 'c1.xhtml', para: 1, startMs: 5000, endMs: 9000 }],
      }),
    ),
    upload(
      'lines.json',
      JSON.stringify({ segments: [{ startMs: 0, endMs: 900, text: `${mark} again` }] }),
    ),
  ]);
  return {
    mark,
    person: me,
    book,
    other,
    trashed,
    author,
    ebook: ebook.id,
    audiobook: audiobook.id,
    extra: extra.id,
    ebookFile: ebook.file,
    shelf,
    view,
    deck: deck!.id,
    card: card.id,
    notes: notes.id,
    source,
    job,
    look,
    backup,
    report,
    device,
    invitation,
    audio,
    text,
    spans,
    lines,
  };
}
