/**
 * For the tests of what people add to someone else's shared book: the owner's book with things of three people on
 * it (its owner's, those of someone who added files, notes and cards, and a reader's), what each of them finds, and
 * whether the library is in one piece. Files are real ones, on disk or in the bucket.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, vi } from 'vite-plus/test';
import type { LiveEvent } from '../src/lib/events.js';
import { Bucket } from '../src/lib/s3.js';
import { mayHear } from '../src/services/access.js';
import { lockBooks } from '../src/services/library.js';
import { shareBook, shareEdition } from '../src/services/sharing.js';
import { moveToBucket, sweepBucket } from '../src/services/storage.js';
import {
  asOther,
  asOwner,
  asThird,
  ctx,
  library,
  other,
  owner,
  reset,
  sendEpub,
  settle,
  third,
} from './access-world.js';
import type { FakeS3 } from './fake-s3.js';
import { MARK, sound } from './full-library.js';
import { system } from './people.js';

export type As = typeof asOwner;
export const PEOPLE = [
  ['owner', () => asOwner],
  ['adder', () => asOther],
  ['reader', () => asThird],
] as const;

/** What the person who added things has on the book. */
export interface Added {
  /** An audiobook everyone may see, with a transcript, and synced with the owner's ebook and with `copy` */
  audio: string;
  /** An ebook everyone may see. The owner's audiobook is synced with it */
  copy: string;
  /** An ebook they keep to themselves */
  draft: string;
  transcript: string;
  /** Their audio with the owner's ebook, their audio with their copy, the owner's audiobook with their copy */
  pairs: { mixed: string; own: string; owners: string };
  /** About their audio and the owner's ebook, with a file. And one about the owner's ebook only. Both are theirs alone */
  notes: string;
  thoughts: string;
  /** Cards: about their audio, answered once; about the owner's ebook */
  cards: { heard: string; read: string };
  deck: string;
  shelf: string;
  /** The owner's own: notes and a card about the added audio */
  owners: { notes: string; card: string };
  readerShelf: string;
}

export const at = (editionId: string, fraction = 0.3) => ({ editionId, fraction });
export const place = (editionId: string, fraction: number) => ({
  locator: { ...at(editionId, fraction), audioMs: 100 },
  fraction,
  label: 'Here',
  clientUpdatedAt: new Date().toISOString(),
});
const provenance = { madeBy: 'owner' as const };
const upload = async (as: As, name: string, bytes: Buffer) =>
  (await as('POST', `/uploads?name=${encodeURIComponent(name)}`, bytes)).id as string;

/** Add a file to a book by the API, as anyone would. */
export async function addTo(as: As, book: string, name: string, title: string, more: object = {}) {
  const id = name.endsWith('.epub')
    ? await sendEpub(as as typeof asOther, title)
    : await upload(as, name, sound(ctx.config.workDir, title));
  const e = await as('POST', `/books/${book}/editions`, {
    files: [{ upload: id }],
    title,
    ...more,
  });
  return e.id as string;
}
const pair = async (as: As, audio: string, ebookEditionId: string) =>
  (
    await as('PUT', `/editions/${audio}/alignment`, {
      ebookEditionId,
      granularity: 'paragraph',
      coverage: 1,
      spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }],
      provenance,
    })
  ).id as string;
const note = async (as: As, title: string, more: object) =>
  (
    await as('POST', `/books/${library.book}/derived`, {
      kind: 'summary',
      title,
      format: 'markdown',
      ...('upload' in more ? {} : { body: `${title}, all of it.` }),
      provenance,
      ...more,
    })
  ).id as string;
const card = (as: As, question: string, edition: string) =>
  as('POST', '/cards', {
    bookId: library.book,
    question,
    answer: 'Yes',
    source: { label: 'One', locator: at(edition) },
  });
const shelfWith = async (as: As, name: string, book: string) => {
  const { id } = await as('POST', '/shelves', { name });
  await as('POST', `/shelves/${id}/books`, { bookId: book });
  return id as string;
};

/** The owner's book, shared, and what three people did with it. */
export async function gather(): Promise<Added> {
  await reset();
  const book = library.book;
  await shareBook(owner.ctx, book);
  const audio = await addTo(asOther, book, 'a.mp3', 'Pip aloud', {
    sourceEditionId: library.ebook,
  });
  const copy = await addTo(asOther, book, 'c.epub', 'Pip’s copy');
  const draft = await addTo(asOther, book, 'd.epub', 'Pip’s draft', { extent: 'companion' });
  for (const e of [audio, copy]) await shareEdition(other.ctx, e, true);
  const transcript = await asOther('PUT', `/editions/${audio}/transcript`, {
    segments: [{ startMs: 0, endMs: 900, text: 'Whispered aloud' }],
    provenance,
  });
  const pairs = {
    mixed: await pair(asOther, audio, library.ebook),
    own: await pair(asOther, audio, copy),
    owners: await pair(asOwner, library.audiobook, copy),
  };
  const notes = await note(asOther, 'Pip’s notes', {
    upload: await upload(asOther, 'notes.md', Buffer.from('Pip wrote this down.')),
    sources: [audio, library.ebook],
    scope: { editionId: audio, chapter: 'One', start: at(audio), end: at(audio) },
  });
  const thoughts = await note(asOther, 'Pip’s thoughts', {
    sources: [library.ebook],
    scope: { editionId: library.ebook, chapter: 'Two', start: at(library.ebook) },
  });
  const heard = await card(asOther, 'Pip heard?', audio);
  const read = await card(asOther, 'Pip read?', library.ebook);
  await asOther('POST', `/review/${heard.id}`, { rating: 'good', durationMs: 5 });
  const shelf = await shelfWith(asOther, 'Pip’s shelf', book);
  await asOther('PATCH', `/editions/${audio}`, { preferred: true });
  await asOther('PATCH', `/editions/${library.ebook}`, { preferred: true });
  for (const [e, f] of [
    [audio, 0.2],
    [draft, 0.5],
    [library.ebook, 0.6],
  ] as const)
    await asOther('PUT', `/progress/${e}`, place(e, f));

  const owners = {
    notes: await note(asOwner, 'About Pip’s reading', {
      sources: [audio],
      scope: { editionId: audio, chapter: 'One', start: at(audio) },
    }),
    card: (await card(asOwner, 'Who reads?', audio)).id as string,
  };
  await asOwner('PUT', `/progress/${audio}`, place(audio, 0.7));
  await asOwner('PATCH', `/editions/${copy}`, { preferred: true });

  await asThird('PUT', `/progress/${library.ebook}`, place(library.ebook, 0.8));
  await asThird('PUT', `/progress/${audio}`, place(audio, 0.9));
  await asThird('PATCH', `/editions/${audio}`, { preferred: true });
  const readerShelf = await shelfWith(asThird, 'Daggoo’s shelf', book);
  return {
    audio,
    copy,
    draft,
    transcript: transcript.id,
    pairs,
    notes,
    thoughts,
    cards: { heard: heard.id, read: read.id },
    deck: heard.deckId,
    shelf,
    owners,
    readerShelf,
  };
}

/** What someone finds of a book, in short. */
export async function finds(as: As, book: string): Promise<any> {
  const status = (url: string) =>
    as('GET', url).then(
      (a) => a,
      (e: Error) => e.message.slice(0, 3),
    );
  const b = await status(`/books/${book}`);
  if (typeof b === 'string') {
    expect(await status(`/books/${book}/derived`)).toBe(b);
    return b;
  }
  const { items } = await as('GET', `/books/${book}/derived`);
  expect(items.map((i: any) => i.id)).toEqual(b.derived.map((i: any) => i.id));
  const deck = await as('GET', `/decks/${book}`);
  return {
    files: b.editions.map((e: any) => `${e.title}${e.hidden ? ' (hidden)' : ''}`).sort(),
    made: b.derived.map((d: any) => d.title).sort(),
    pairs: b.readAlongs.length as number,
    cards: deck.cards.map((c: any) => c.question).sort(),
    places: Object.fromEntries(
      b.editions.filter((e: any) => e.progress).map((e: any) => [e.title, e.progress.fraction]),
    ),
    chosen: b.editions.filter((e: any) => e.preferred).map((e: any) => e.title),
    shelves: b.shelves.map((s: any) => s.name),
  };
}

/** The titles of someone's library, and what they have to study. */
export async function shelfOf(as: As) {
  const [books, decks, trash] = await Promise.all(
    ['/books', '/decks', '/trash'].map((u) => as('GET', u)),
  );
  return {
    books: books.items.map((b: any) => b.title).sort() as string[],
    decks: decks.items.map((d: any) => [d.bookTitle, d.total]) as [string, number][],
    trash: trash.items.map((b: any) => b.title) as string[],
  };
}

/** The other person's own book that came of theirs on the owner's. */
export async function ownBookOf(as: As, title = `${MARK} Nights`): Promise<string> {
  const { items } = await as('GET', '/books');
  const found = items.filter((b: any) => b.title === title);
  expect(found).toHaveLength(1);
  return found[0].id;
}

// ---------------------------------------------------------------------------- live, and at once

/** The live updates each of the three gets while this runs. */
export async function hears(work: () => Promise<unknown>) {
  // (What was said before has arrived.)
  await settle();
  const heard: [string, LiveEvent][] = [];
  const stops = Object.entries({ owner, adder: other, reader: third }).map(([name, p]) =>
    ctx.hub!.subscribe(mayHear(p.ctx), (e) => heard.push([name, e])),
  );
  await work();
  await settle();
  for (const stop of stops) stop();
  return heard.map(([name, e]) => [name, e.data] as [string, { reason: string; bookId?: string }]);
}

/** Who of them hears of the library while this runs, for this reason. */
export const whoHears = async (reason: string, work: () => Promise<unknown>) =>
  (await hears(work)).filter(([, e]) => e.reason === reason).map(([name]) => name);

/** Wait until this many are waiting for a lock. */
export const waiting = (n: number) =>
  vi.waitFor(
    async () => {
      const [r] = await ctx.sql<{ n: number }[]>`
        select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      expect(r!.n).toBe(n);
    },
    { timeout: 20_000, interval: 20 },
  );
/** Do these at once, with the book held until each of them waits for it, in this order. */
export async function inTurn(...work: (() => Promise<unknown>)[]) {
  const running: Promise<unknown>[] = [];
  await ctx.sql.begin(async (tx) => {
    await lockBooks(tx, library.book);
    for (const [i, w] of work.entries()) {
      running.push(w().catch((e: unknown) => e));
      await waiting(i + 1);
    }
  });
  return Promise.all(running);
}

// ---------------------------------------------------------------------------- in one piece

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as any[])
    .filter((d) => d.isFile())
    .map((d) => path.relative(dir, path.join(d.parentPath, d.name)))
    .sort();
}

/**
 * Every file the database names is where it says, whole; and (unless `strays`) nothing else is in the library.
 * With `s3`, files may be in the bucket.
 */
export async function filesAreRight({
  strays = false,
  s3,
}: { strays?: boolean; s3?: FakeS3 } = {}) {
  const root = ctx.config.libraryDir;
  const named = new Set<string>();
  const files = await ctx.sql<
    { folder: string; rel_path: string; sha256: string; object_key: string | null; title: string }[]
  >`select b.folder, f.rel_path, f.sha256, f.object_key, e.title from files f join editions e on e.id = f.edition_id
    join books b on b.id = e.book_id`;
  for (const f of files) {
    const rel = path.join(f.folder, f.rel_path);
    if (f.object_key) {
      const object = [...s3!.objects].find(([k]) => k.endsWith(f.object_key!));
      expect(object && sha(object[1]), `${f.title}, in the bucket`).toBe(f.sha256);
      continue;
    }
    expect(existsSync(path.join(root, rel)), `${f.title}: ${rel}`).toBe(true);
    expect(sha(readFileSync(path.join(root, rel))), rel).toBe(f.sha256);
    expect(named.has(rel), `two rows for ${rel}`).toBe(false);
    named.add(rel);
  }
  const others = await ctx.sql<{ rel: string; what: string }[]>`
    select b.folder || '/' || v.rel_path as rel, 'notes' as what from derived_versions v
      join derived_items i on i.id = v.item_id join books b on b.id = i.book_id where v.rel_path is not null
    union select folder || '/' || c, 'cover' from books, unnest(array[cover_path, cover_sm_path]) c where c is not null
    union select b.folder || '/' || c, 'an old cover' from editions e join books b on b.id = e.book_id,
      unnest(array[e.was_book->'cover'->>'lg', e.was_book->'cover'->>'sm']) c where c is not null
    union select '.carrel-reports/' || id, 'a screenshot' from problem_reports
      where screenshot_type is not null and screenshot_key is null`;
  for (const { rel, what } of others) {
    expect(existsSync(path.join(root, rel)), `${what}: ${rel}`).toBe(true);
    named.add(rel);
  }
  if (strays) return;
  const left = filesUnder(root).filter((f) => !named.has(f) && path.basename(f) !== 'book.json');
  expect(left).toEqual([]);
  const folders = (await ctx.sql<{ folder: string }[]>`select folder from books`).map(
    (b) => b.folder,
  );
  const json = filesUnder(root).filter((f) => path.basename(f) === 'book.json');
  for (const f of json) expect(folders, f).toContain(path.dirname(f));
}

/** What must be true of the rows whatever happened. Each query finds what's wrong. */
export async function rowsAreRight() {
  const { sql } = ctx;
  const wrong = {
    'added to their own book': sql`select e.title from editions e join books b on b.id = e.book_id where e.added_by = b.owner_id`,
    'shared separately, and the book’s own': sql`select title from editions where added_by is null and shared_at is not null`,
    'a card in another book than its deck': sql`select question from cards c join decks d on d.id = c.deck_id where d.book_id <> c.book_id`,
    'made for editions of another book': sql`select i.title from derived_items i, unnest(i.sources) s where i.kind in ('transcript', 'read_along')
      and not exists (select 1 from editions e where e.id = s and e.book_id = i.book_id)`,
    'a choice of another book’s edition': sql`select ub.user_id from user_books ub join editions e on e.id in (ub.preferred_ebook_id, ub.preferred_audiobook_id)
      where e.book_id <> ub.book_id`,
    'left on a private book of someone else’s': sql`
      select 'card' from cards c join decks d on d.id = c.deck_id join books b on b.id = d.book_id where b.shared_at is null and b.owner_id <> d.owner_id
      union all select 'notes' from derived_items i join books b on b.id = i.book_id where b.shared_at is null and b.owner_id <> i.owner_id
      union all select 'file' from editions e join books b on b.id = e.book_id where b.shared_at is null and e.added_by is not null`,
    'made from an edition of another book': sql`select e.title from editions e join editions s on s.id = e.source_edition_id where s.book_id <> e.book_id`,
  };
  for (const [what, query] of Object.entries(wrong)) expect([...(await query)], what).toEqual([]);
}

/** book.json, once it says what the database does. */
export async function bookJson(book: string): Promise<any> {
  const [b] = await ctx.sql<
    { folder: string }[]
  >`select folder from books where id = ${book}::uuid`;
  return JSON.parse(readFileSync(path.join(ctx.config.libraryDir, b!.folder, 'book.json'), 'utf8'));
}

/** Delete from the bucket what nothing in the library names any more. */
export const sweep = () => sweepBucket(system(ctx), new Bucket(ctx.config.libraryS3!));

/** Move every file to the bucket, and delete what isn't needed there. */
export async function toBucket() {
  await moveToBucket(system(ctx), { settleMs: -1000 });
  await sweep();
  const [left] = await ctx.sql<{ n: number }[]>`
    select count(*)::int as n from files where object_key is null`;
  expect(left!.n).toBe(0);
}
