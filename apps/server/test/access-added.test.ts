/**
 * What people add to a book that someone else shares: who finds it, and what becomes of everyone's things when the
 * book stops being shared, goes in the trash, is deleted for good, joined with another or split, or when one file is
 * hidden or removed. Three people: the book's owner, someone who added files, notes and cards, and a reader.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { LiveEvent } from '../src/lib/events.js';
import { audienceOfBook, audienceOfEdition, mayHear } from '../src/services/access.js';
import { furthestInBook } from '../src/services/books.js';
import { separateEdition } from '../src/services/move-editions.js';
import { hideEdition, shareBook, shareEdition, stopSharingBook } from '../src/services/sharing.js';
import { emptyOldTrash } from '../src/services/trash.js';
import {
  addTo,
  at,
  bookJson,
  filesAreRight,
  finds,
  gather,
  ownBookOf,
  PEOPLE,
  place,
  rowsAreRight,
  shelfOf,
  type Added,
} from './added-world.js';
import {
  agentSays,
  asOther,
  asOwner,
  asThird,
  ctx,
  everyRow,
  everything,
  ids,
  library,
  other,
  owner,
  sendEpub,
  settle,
  startWorld,
  stopWorld,
  third,
} from './access-world.js';
import { runLibraryJob } from '../src/services/library-jobs.js';
import { lockBooks } from '../src/services/library.js';
import { MARK, sound } from './full-library.js';
import { epub } from './make-epub.js';
import { system } from './people.js';

let added: Added;
const NIGHTS = `${MARK} Nights`;
const DAYS = `${MARK} Days`;
const THEIRS = ['Pip aloud', 'Pip’s copy'];
const CAME = [NIGHTS, `${MARK} Nights again`, `${MARK} Nights by ear`];

beforeAll(() => startWorld('added'));
afterAll(stopWorld);
beforeEach(async () => {
  added = await gather();
});

const refused = async (request: Promise<unknown>, status: number) =>
  expect(request).rejects.toThrow(new RegExp(`^${status} `));

/** What each of the three finds of the book. */
const all = async (book = library.book) => {
  const out: Record<string, any> = {};
  for (const [name, as] of PEOPLE) out[name] = await finds(as(), book);
  return out;
};
const libraries = async () => {
  const out: Record<string, any> = {};
  for (const [name, as] of PEOPLE) out[name] = await shelfOf(as());
  return out;
};

/** What each of them hears of the library while this runs, but for reasons that say nothing here. */
async function whoHears(reason: string, work: () => Promise<unknown>) {
  const heard: [string, LiveEvent][] = [];
  const stops = Object.entries({ owner, adder: other, reader: third }).map(([name, p]) =>
    ctx.hub!.subscribe(mayHear(p.ctx), (e) => heard.push([name, e])),
  );
  await work();
  await settle();
  for (const stop of stops) stop();
  return heard.filter(([, e]) => (e.data as any).reason === reason).map(([name]) => name);
}

const inOnePiece = async () => {
  await settle();
  await filesAreRight();
  await rowsAreRight();
};

/** The book as everyone finds it before anything happens. */
const BEFORE = {
  owner: {
    files: [...THEIRS, ...CAME].sort(),
    made: [
      'About Pip’s reading',
      'Read-along',
      'Read-along',
      'Read-along',
      'Read-along',
      'Transcript',
      'Transcript',
      `${MARK} in short`,
    ],
    pairs: 4,
    cards: [`Where is ${MARK}?`, 'Who reads?', `${MARK}?`],
    places: { [NIGHTS]: 0.4, [`${MARK} Nights by ear`]: 0.4, 'Pip aloud': 0.7 },
    chosen: ['Pip’s copy'],
    shelves: [`${MARK} shelf`],
  },
  adder: {
    files: [...THEIRS, 'Pip’s draft', ...CAME].sort(),
    made: [
      'Pip’s notes',
      'Pip’s thoughts',
      'Read-along',
      'Read-along',
      'Read-along',
      'Read-along',
      'Transcript',
      'Transcript',
    ],
    pairs: 4,
    cards: ['Pip heard?', 'Pip read?'],
    places: { 'Pip aloud': 0.2, 'Pip’s draft': 0.5, [NIGHTS]: 0.6 },
    chosen: [NIGHTS, 'Pip aloud'],
    shelves: ['Pip’s shelf'],
  },
  reader: {
    files: [...THEIRS, ...CAME].sort(),
    made: ['Read-along', 'Read-along', 'Read-along', 'Read-along', 'Transcript', 'Transcript'],
    pairs: 4,
    cards: [],
    places: { [NIGHTS]: 0.8, 'Pip aloud': 0.9 },
    chosen: ['Pip aloud'],
    shelves: ['Daggoo’s shelf'],
  },
};
/** The owner's, once nothing of anyone else's is on it. */
const OWNERS_ALONE = {
  files: CAME,
  made: ['About Pip’s reading', 'Read-along', 'Transcript', `${MARK} in short`],
  pairs: 1,
  cards: BEFORE.owner.cards,
  places: { [NIGHTS]: 0.4, [`${MARK} Nights by ear`]: 0.4 },
  chosen: [],
  shelves: [`${MARK} shelf`],
};
/** What the person who added things goes on with. */
const KEPT = {
  files: ['Pip aloud', 'Pip’s copy', 'Pip’s draft'],
  made: ['Pip’s notes', 'Pip’s thoughts', 'Read-along', 'Transcript'],
  pairs: 1,
  cards: BEFORE.adder.cards,
  places: { 'Pip aloud': 0.2, 'Pip’s draft': 0.5 },
  chosen: ['Pip aloud'],
  shelves: ['Pip’s shelf'],
};

/** Their own book is all theirs, with every way in, and nothing in it leads to what they lost. */
async function keptWell(book: string) {
  expect(await finds(asOther, book)).toEqual(KEPT);
  const b = await asOther('GET', `/books/${book}`);
  expect(b.authors.map((a: any) => a.name)).toEqual([`${MARK} Author`]);
  expect(b.description).toBe(`${MARK} is far`);
  expect(b.coverUrl).toBeTruthy();
  const cover = await agentCover(book);
  expect(cover).toBe(`${MARK} cover`);
  const text = JSON.stringify([
    b,
    await asOther('GET', `/decks/${book}`),
    await asOther('GET', `/derived/${added.notes}`),
    await asOther('GET', `/derived/${added.thoughts}`),
    await agentSays(other, 'get_book', { book_id: book }),
  ]);
  for (const gone of [library.book, library.ebook, library.audiobook])
    expect(text).not.toContain(gone);
  // Everything is where it was, by the same ids.
  expect(b.editions.find((e: any) => e.id === added.audio).hasTranscript).toBe(true);
  expect(b.editions.find((e: any) => e.id === added.audio).sourceEditionId).toBeUndefined();
  expect(b.deck).toMatchObject({ id: added.deck, total: 2 });
  const { cards } = await asOther('GET', `/decks/${added.deck}`);
  const byId = Object.fromEntries(cards.map((c: any) => [c.id, c]));
  expect(byId[added.cards.heard]).toMatchObject({
    state: 'review',
    source: { label: 'One', locator: at(added.audio) },
  });
  expect(byId[added.cards.read].source).toEqual({ label: 'One' });
  expect((await asOther('GET', '/study/stats')).reviewsToday).toBe(1);
  expect(await asOther('GET', `/derived/${added.notes}`)).toMatchObject({
    sources: [added.audio],
    scope: { editionId: added.audio, start: at(added.audio) },
  });
  expect(await asOther('GET', `/derived/${added.thoughts}`)).toMatchObject({
    sources: [],
    scope: { chapter: 'Two' },
    body: 'Pip’s thoughts, all of it.',
  });
  expect(await content(`/derived/${added.notes}/content`)).toBe('Pip wrote this down.');
  expect(await asOther('GET', `/search?q=mine&bookId=${book}`)).toMatchObject({
    passages: expect.arrayContaining([expect.objectContaining({ bookId: book })]),
  });
  await asOther('GET', `/editions/${added.audio}/alignment?ebook=${added.copy}`);
  const json = await bookJson(book);
  expect(json).toMatchObject({ id: book, title: NIGHTS });
  expect(json.editions.map((e: any) => e.id).sort()).toEqual(
    [added.audio, added.copy, added.draft].sort(),
  );
  for (const e of json.editions) {
    expect(e).not.toHaveProperty('addedBy');
    expect(e).not.toHaveProperty('sourceEditionId');
  }
  expect(json.derived.every((d: any) => !d.madeBy)).toBe(true);
  // And it's nobody else's.
  for (const as of [asOwner, asThird]) expect(await finds(as, book)).toBe('404');
}
const answer = async (p: typeof other, url: string) => {
  const { app } = await import('./access-world.js');
  const res = await app.request(`/api/v1${url}`, {
    headers: { authorization: `Bearer ${p.session}` },
  });
  expect(res.status, url).toBe(200);
  return res.text();
};
const content = (url: string) => answer(other, url);
const agentCover = (book: string) => answer(other, `/books/${book}/cover`);

/** The owner's own, with nothing in it that leads to what others took along. */
async function ownersAlone() {
  expect(await finds(asOwner, library.book)).toEqual(OWNERS_ALONE);
  const text = JSON.stringify([
    await asOwner('GET', `/books/${library.book}`),
    await asOwner('GET', `/decks/${library.deck}`),
    await asOwner('GET', `/derived/${added.owners.notes}`),
    await agentSays(owner, 'get_book', { book_id: library.book }),
    await bookJson(library.book),
  ]);
  for (const gone of [added.audio, added.copy, added.draft, added.notes, ids.other])
    expect(text).not.toContain(gone);
  expect((await asOwner('GET', `/derived/${added.owners.notes}`)).scope).toEqual({
    chapter: 'One',
  });
  for (const e of [added.audio, added.copy, added.draft])
    await refused(asOwner('GET', `/editions/${e}`), 404);
}

// ---------------------------------------------------------------------------- adding

describe('adding to a book that someone shares', () => {
  it('shows each what they may see', async () => {
    expect(await all()).toEqual(BEFORE);
    await inOnePiece();
    // A file keeps the name it was given, and a second one of that name gets another.
    const again = await addTo(asOther, library.book, 'c.epub', 'Pip’s copy ');
    await refused(asThird('GET', `/editions/${again}`), 404);
    await inOnePiece();
    const json = await bookJson(library.book);
    const of = (id: string) => json.editions.find((e: any) => e.id === id);
    expect(of(added.audio)).toMatchObject({ addedBy: ids.other, shared: true });
    expect(of(added.audio)).not.toHaveProperty('hidden');
    expect(of(added.draft)).toMatchObject({ addedBy: ids.other, shared: false });
    expect(of(library.ebook)).not.toHaveProperty('addedBy');
    expect(json.derived.find((d: any) => d.id === added.notes).madeBy).toBe(ids.other);
    expect(json.derived.find((d: any) => d.id === library.notes)).not.toHaveProperty('madeBy');
  });

  it('doesn’t give the book a cover, which its owner’s own file does', async () => {
    await shareBook(owner.ctx, library.other);
    const [b] = await ctx.sql<{ folder: string }[]>`
      update books set cover_path = null where id = ${library.other}::uuid returning folder`;
    rmSync(path.join(ctx.config.libraryDir, b!.folder, 'cover.jpg'));
    const jpg = path.join(ctx.config.workDir, 'red.jpg');
    const red = ['-f', 'lavfi', '-i', 'color=red:s=300x450', '-frames:v', '1', jpg];
    execFileSync('ffmpeg', ['-y', '-v', 'error', ...red]);
    const cover = async (as: typeof asOwner, title: string) => {
      const file = epub(title, 'Pip', ['Red.'], readFileSync(jpg));
      const { id } = await as('POST', '/uploads?name=red.epub', file);
      await as('POST', `/books/${library.other}/editions`, { files: [{ upload: id }] });
      return !!(await asOwner('GET', `/books/${library.other}`)).coverUrl;
    };
    expect(await cover(asOther, 'Pip’s red')).toBe(false);
    expect(await cover(asOwner, 'Red')).toBe(true);
    await inOnePiece();
  });

  it('is private at first, and leaves the book as its owner has it', async () => {
    await shareBook(owner.ctx, library.other);
    const was = await finds(asOwner, library.book);
    // (Looking at a book makes its deck.)
    await finds(asOwner, library.other);
    const before = await everything(ids.other);
    const sent = await sendEpub(asOther, 'Mine alone');
    const text = await agentSays(other, 'add_edition', {
      book_id: library.other,
      files: [{ upload_id: sent }],
      title: 'Mine alone',
      preferred: true,
    });
    const id = /edition_id: ([0-9a-f-]+)/.exec(text)![1]!;
    expect((await finds(asOther, library.other)).files).toEqual(['Mine alone', DAYS]);
    for (const as of [asOwner, asThird]) {
      expect((await finds(as, library.other)).files).toEqual([DAYS]);
      await refused(as('GET', `/editions/${id}`), 404);
    }
    expect(await everything(ids.other)).toEqual(before);
    expect(await finds(asOwner, library.book)).toEqual(was);
    // The same file, added by its owner: nothing says that someone has it already.
    const [file] = await ctx.sql<{ sha256: string }[]>`
      select sha256 from files where edition_id = ${id}::uuid`;
    const theirs = await asOwner('POST', `/books/${library.other}/editions`, {
      files: [{ upload: await sendEpub(asOwner, 'Mine alone') }],
    });
    const [same] = await ctx.sql<{ sha256: string }[]>`
      select sha256 from files where edition_id = ${theirs.id}::uuid`;
    expect(same).toEqual(file);
    await inOnePiece();
  });
});

// ---------------------------------------------------------------------------- not shared any more

describe('when its owner stops sharing the book', () => {
  it('everyone who added something goes on with it in a book of their own, and the rest lose it', async () => {
    expect(await whoHears('book_unshared', () => stopSharingBook(owner.ctx, library.book))).toEqual(
      ['owner', 'adder', 'reader'],
    );
    await inOnePiece();
    const book = await ownBookOf(asOther);
    expect(book).not.toBe(library.book);
    await keptWell(book);
    await ownersAlone();
    for (const as of [asOther, asThird]) expect(await finds(as, library.book)).toBe('404');
    expect(await libraries()).toEqual({
      owner: { books: [DAYS, NIGHTS], decks: [[NIGHTS, 3]], trash: [`${MARK} Lost`] },
      adder: { books: [NIGHTS], decks: [[NIGHTS, 2]], trash: [] },
      reader: { books: [], decks: [], trash: [] },
    });
    // Their places are kept, and show nowhere.
    expect((await asThird('GET', '/library/home')).continue).toEqual([]);
    expect(await asThird('GET', '/shelves')).toMatchObject({ items: [{ bookCount: 0 }] });
    expect(
      await ctx.sql`select fraction from progress where user_id = ${ids.third}::uuid order by 1`,
    ).toEqual([{ fraction: 0.8 }, { fraction: 0.9 }]);
    for (const e of [library.ebook, added.audio]) {
      expect(await asThird('GET', `/progress/${e}`)).toBeNull();
      await refused(asThird('GET', `/editions/${e}`), 404);
    }
    // Once is enough.
    const rows = await everyRow();
    expect(await stopSharingBook(owner.ctx, library.book)).toEqual([]);
    expect(await everyRow()).toEqual(rows);
  });

  it('someone whose only file its owner had hidden goes on with that', async () => {
    const file = await addTo(asThird, library.book, 'tale.epub', 'Daggoo’s');
    await shareEdition(third.ctx, file, true);
    await hideEdition(owner.ctx, file, true);
    await stopSharingBook(owner.ctx, library.book);
    expect((await finds(asThird, await ownBookOf(asThird))).files).toEqual(['Daggoo’s']);
    await inOnePiece();
  });

  it('sharing it again doesn’t bring any of that back, but finds everyone where they were', async () => {
    await stopSharingBook(owner.ctx, library.book);
    const book = await ownBookOf(asOther);
    await shareBook(owner.ctx, library.book);
    // But everyone is where they were in it, and what they chose of it still opens.
    const again = { files: CAME, made: ['Read-along', 'Transcript'], pairs: 1, cards: [] };
    expect(await all()).toEqual({
      owner: OWNERS_ALONE,
      adder: { ...again, places: { [NIGHTS]: 0.6 }, chosen: [NIGHTS], shelves: [] },
      reader: { ...again, places: { [NIGHTS]: 0.8 }, chosen: [], shelves: ['Daggoo’s shelf'] },
    });
    // Also in the file that went, for whoever may open it again.
    const place = await asOwner('GET', `/progress/${added.audio}`);
    expect(place).toBeNull();
    await shareBook(other.ctx, book);
    expect((await finds(asOwner, book)).places).toEqual({ 'Pip aloud': 0.7 });
    // (What they had shared on the old book isn't shared on their own.)
    expect(await finds(asThird, book)).toMatchObject({
      made: ['Read-along', 'Transcript'],
      places: { 'Pip aloud': 0.9 },
    });
    expect(await finds(asOther, book)).toEqual(KEPT);
    expect((await shelfOf(asOther)).books).toEqual([NIGHTS, NIGHTS]);
    await inOnePiece();
  });

  it('a card or a note is enough for a book of one’s own, and each gets their own', async () => {
    await asThird('POST', '/cards', { bookId: library.book, question: 'Daggoo’s?', answer: 'Yes' });
    const kept = await stopSharingBook(owner.ctx, library.book);
    expect(kept.map((k) => k.person).sort()).toEqual([ids.other, ids.third].sort());
    await inOnePiece();
    await keptWell(await ownBookOf(asOther));
    const book = await ownBookOf(asThird);
    expect(await finds(asThird, book)).toEqual({
      files: [],
      made: [],
      pairs: 0,
      cards: ['Daggoo’s?'],
      places: {},
      chosen: [],
      shelves: ['Daggoo’s shelf'],
    });
    expect(await answer(third, `/books/${book}/cover`)).toBe(`${MARK} cover`);

    await gather();
    const note = { kind: 'summary', title: 'Daggoo’s', format: 'markdown', body: 'Short.' };
    await asThird('POST', `/books/${library.book}/derived`, {
      ...note,
      provenance: { madeBy: 'owner' },
    });
    await stopSharingBook(owner.ctx, library.book);
    expect((await finds(asThird, await ownBookOf(asThird))).made).toEqual(['Daggoo’s']);
    await inOnePiece();
  });

  it('a read-along across two people’s files goes, and each keeps their file', async () => {
    // The reader adds a narration of the ebook that the other person added.
    const theirs = await addTo(asThird, library.book, 'e.mp3', 'Daggoo aloud');
    await asThird('PUT', `/editions/${theirs}/alignment`, {
      ebookEditionId: added.copy,
      granularity: 'paragraph',
      coverage: 1,
      spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }],
      provenance: { madeBy: 'owner' },
    });
    expect((await finds(asThird, library.book)).pairs).toBe(5);
    await stopSharingBook(owner.ctx, library.book);
    await inOnePiece();
    expect(await finds(asThird, await ownBookOf(asThird))).toMatchObject({
      files: ['Daggoo aloud'],
      pairs: 0,
      made: [],
    });
    await keptWell(await ownBookOf(asOther));
    await ownersAlone();
  });

  it('is its owner’s to do', async () => {
    const rows = await everyRow();
    for (const p of [other, third]) {
      await expect(stopSharingBook(p.ctx, library.book)).rejects.toThrow('Only the person');
      await expect(shareBook(p.ctx, library.book)).rejects.toThrow('Only the person');
      await expect(shareBook(p.ctx, library.other)).rejects.toThrow('not found');
    }
    expect(await everyRow()).toEqual(rows);
  });
});

// ---------------------------------------------------------------------------- trash

describe('when its owner puts the book in the trash', () => {
  const trash = () => asOwner('DELETE', `/books/${library.book}`);

  it('it is hidden from everyone else at once, and nothing moves', async () => {
    const { books: _b, ...rows } = await everyRow();
    expect(await whoHears('book_trashed', trash)).toEqual(['owner', 'adder', 'reader']);
    // From then on only its owner hears of it, and of what is in it.
    for (const to of [
      audienceOfBook(owner.ctx, library.book),
      audienceOfEdition(owner.ctx, library.ebook),
      audienceOfEdition(owner.ctx, added.audio),
    ])
      expect(await to).toEqual({ people: [ids.owner] });
    // And nobody of what someone kept to themselves on it: they don't see the book either.
    expect(await audienceOfEdition(owner.ctx, added.draft)).toEqual({ people: [] });
    const { books: _a, ...now } = await everyRow();
    expect(now).toEqual(rows);
    await filesAreRight();
    expect(await all()).toEqual({ owner: '404', adder: '404', reader: '404' });
    expect(await libraries()).toEqual({
      owner: { books: [DAYS], decks: [], trash: [NIGHTS, `${MARK} Lost`] },
      adder: { books: [], decks: [], trash: [] },
      reader: { books: [], decks: [], trash: [] },
    });
    for (const url of [
      `/editions/${added.draft}`,
      `/editions/${added.audio}/transcript`,
      `/derived/${added.thoughts}`,
      `/decks/${added.deck}`,
    ])
      await refused(asOther('GET', url), 404);
    for (const [as, e] of [
      [asOther, added.audio],
      [asThird, library.ebook],
    ] as const)
      expect(await as('GET', `/progress/${e}`)).toBeNull();
  });

  it('restoring brings everything back', async () => {
    const { books: _b, ...rows } = await everyRow();
    await trash();
    expect(
      await whoHears('book_restored', () => asOwner('POST', `/trash/${library.book}/restore`)),
    ).toEqual(['owner', 'adder', 'reader']);
    expect(await all()).toEqual(BEFORE);
    const { books: _a, ...now } = await everyRow();
    expect(now).toEqual(rows);
    await inOnePiece();
  });

  it.each([
    ['its owner deletes it for good', () => asOwner('DELETE', `/trash/${library.book}`)],
    ['its owner empties the trash', () => asOwner('DELETE', '/trash')],
    [
      'it has been there long enough',
      () => emptyOldTrash(system(ctx), new Date(Date.now() + 400 * 86_400_000)),
    ],
  ])('what people added goes on in books of their own when %s', async (_when, remove) => {
    await trash();
    const hears = await whoHears('book_deleted', remove);
    // (The owner had one more in the trash. A reader doesn't hear about a book they no longer saw.)
    expect(new Set(hears)).toEqual(new Set(['owner', 'adder']));
    await inOnePiece();
    await keptWell(await ownBookOf(asOther));
    expect(await finds(asOwner, library.book)).toBe('404');
    const { owner: o, reader } = await libraries();
    expect(o).toMatchObject({ books: [DAYS], decks: [] });
    expect(o.trash).not.toContain(NIGHTS);
    expect(reader).toEqual({ books: [], decks: [], trash: [] });
    // Their places in what is gone went with it. The adder's own moved along (`keptWell`).
    expect(
      await ctx.sql`select distinct edition_id from progress where user_id <> ${ids.other}::uuid`,
    ).toEqual([{ edition_id: added.audio }]);
    for (const as of [asOwner, asThird])
      expect(await as('GET', `/progress/${added.audio}`)).toBeNull();
  });

  it('a private book goes with all that is in it, for someone else to notice nothing', async () => {
    await stopSharingBook(owner.ctx, library.book);
    const kept = await finds(asOther, await ownBookOf(asOther));
    await trash();
    expect(
      await whoHears('book_deleted', () => asOwner('DELETE', `/trash/${library.book}`)),
    ).toEqual(['owner']);
    expect(await finds(asOther, await ownBookOf(asOther))).toEqual(kept);
    await inOnePiece();
  });
});

// ---------------------------------------------------------------------------- one file

describe('a file that someone shared on another’s book', () => {
  /** Without this file, the notes and pairs that go with it. */
  const without = (who: keyof typeof BEFORE, title: string, pairs: number, more = {}) => {
    const b = BEFORE[who];
    const { [title]: _gone, ...places } = b.places as Record<string, number>;
    return {
      ...b,
      files: b.files.filter((f) => f !== title),
      places,
      pairs,
      chosen: b.chosen.filter((t) => t !== title),
      ...more,
    };
  };
  const made = (who: keyof typeof BEFORE, pairs: number, transcripts: number) =>
    [
      ...BEFORE[who].made.filter((m) => m !== 'Read-along' && m !== 'Transcript'),
      ...Array<string>(pairs).fill('Read-along'),
      ...Array<string>(transcripts).fill('Transcript'),
    ].sort();

  it('can be hidden by the book’s owner, who still finds it, marked', async () => {
    expect(
      await whoHears('edition_changed', () => hideEdition(owner.ctx, added.audio, true)),
    ).toEqual(['owner', 'adder', 'reader']);
    const now = await all();
    expect(now.adder).toEqual(BEFORE.adder);
    expect(now.reader).toEqual(without('reader', 'Pip aloud', 2, { made: made('reader', 2, 1) }));
    expect(now.owner).toEqual({
      ...BEFORE.owner,
      files: BEFORE.owner.files.map((f) => (f === 'Pip aloud' ? 'Pip aloud (hidden)' : f)),
      pairs: 2,
    });
    // Its owner can open it, but it isn't part of the book: nothing opens, finds or counts it by itself.
    await asOwner('GET', `/editions/${added.audio}/transcript`);
    const b = await asOwner('GET', `/books/${library.book}`);
    expect(b.furthest).toBe(0.4);
    expect(b.preferred.audiobook).toBe(library.audiobook);
    expect(b.editions.filter((e: any) => e.hidden).map((e: any) => e.id)).toEqual([added.audio]);
    expect(b.readAlong.ebookEditionId).toBe(added.copy);
    const found = async (as: typeof asOwner) =>
      (await as('GET', '/search?q=whispered&transcripts=true')).passages.length;
    expect([await found(asOwner), await found(asOther), await found(asThird)]).toEqual([0, 1, 0]);
    const says = await agentSays(owner, 'get_book', { book_id: library.book });
    expect(says).toMatch(/“Pip aloud”.*the user hid it/);
    // Whoever added it sees that it's hidden, quietly; the reader hears nothing of it.
    const theirs = await asOther('GET', `/books/${library.book}`);
    const marked = (b: any) => b.editions.filter((e: any) => e.hiddenByOwner).map((e: any) => e.id);
    expect(marked(theirs)).toEqual([added.audio]);
    expect(marked(b)).toEqual([]);
    expect(theirs.editions.some((e: any) => e.hidden)).toBe(false);
    expect((await asOther('GET', `/editions/${added.audio}`)).hiddenByOwner).toBe(true);
    expect(JSON.stringify(await asThird('GET', `/books/${library.book}`))).not.toContain('idden');
    const [adders, readers] = await Promise.all(
      [other, third].map((p) => agentSays(p, 'get_book', { book_id: library.book })),
    );
    expect(adders).toMatch(/“Pip aloud”.*the book’s owner hides it from others/);
    expect(adders).not.toContain('the user hid it');
    expect(readers).not.toMatch(/hid it|hides it/);
    // It stays so when they stop sharing it, and when they share it again: only the book's owner can undo it.
    for (const on of [false, true]) {
      await shareEdition(other.ctx, added.audio, on);
      expect(marked(await asOther('GET', `/books/${library.book}`))).toEqual([added.audio]);
    }
    // (The book's file is written after the answer.)
    await vi.waitFor(
      async () =>
        expect(
          (await bookJson(library.book)).editions.find((e: any) => e.id === added.audio),
        ).toMatchObject({ shared: true, hidden: true }),
      { timeout: 20_000, interval: 50 },
    );
    // What the reader had with it is there again when it's shown again.
    expect(await asThird('GET', `/progress/${added.audio}`)).toBeNull();
    // What happens to it now is between the two who see it.
    const rename = (title: string) => asOther('PATCH', `/editions/${added.audio}`, { title });
    expect(await whoHears('edition_changed', () => rename('Pip louder'))).toEqual([
      'owner',
      'adder',
    ]);
    await rename('Pip aloud');
    await settle();
    expect(
      await whoHears('edition_changed', () => hideEdition(owner.ctx, added.audio, false)),
    ).toEqual(['owner', 'adder', 'reader']);
    expect(await all()).toEqual(BEFORE);
    expect(JSON.stringify(await asOther('GET', `/books/${library.book}`))).not.toContain('idden');
  });

  it('that its owner had chosen doesn’t open once they hide it, and an edition counts without it', async () => {
    await hideEdition(owner.ctx, added.copy, true);
    const b = await asOwner('GET', `/books/${library.book}`);
    expect(b.preferred.ebook).toBe(library.ebook);
    expect(b.reading.fraction).toBe(0.4);
    expect(b.readAlong.ebookEditionId).toBe(library.ebook);
    // With only an excerpt besides it, places in that count again, and its text is what's read.
    await ctx.sql`update editions set extent = 'excerpt' where book_id = ${library.book}::uuid and added_by is null`;
    const c = await asOwner('GET', `/books/${library.book}`);
    expect(c).toMatchObject({ furthest: 0.7, hasEbook: false });
    await hideEdition(owner.ctx, added.audio, true);
    const d = await asOwner('GET', `/books/${library.book}`);
    expect(d).toMatchObject({ furthest: 0.4, hasEbook: true });
    const text = await agentSays(owner, 'read_text', { book_id: library.book, chapter: 1 });
    expect(text).toContain(`The road to ${MARK}`);
  });

  it('no longer says how far its owner is in the book, or when they last read it, once they hide it', async () => {
    const [days] = (await asOwner('GET', `/books/${library.other}`)).editions;
    await asOwner('PUT', `/progress/${days.id}`, place(days.id, 0.1));
    await ctx.sql`update progress set updated_at = now() + interval '1 minute' where edition_id = ${added.audio}::uuid`;
    const lastRead = async () => [
      (await asOwner('GET', '/books?sort=opened')).items[0].id,
      (await asOwner('GET', '/library/home')).continue[0].id,
    ];
    expect(await lastRead()).toEqual([library.book, library.book]);
    expect(await furthestInBook(owner.ctx, library.book)).toBe(0.7);
    await hideEdition(owner.ctx, added.audio, true);
    expect(await lastRead()).toEqual([library.other, library.other]);
    expect(await furthestInBook(owner.ctx, library.book)).toBe(0.4);
  });

  it('isn’t what an agent reads or writes about for its owner, once they hide it', async () => {
    const { ctx: me } = owner;
    // An excerpt of one's own is the book, when all else is hidden: its first chapter doesn't give away everything.
    await ctx.sql`update editions set extent = 'excerpt' where book_id = ${library.book}::uuid and added_by is null`;
    await ctx.sql`insert into text_segments (edition_id, spine_index, spine_href, para, chapter_label, text)
      select ${library.ebook}::uuid, 90, 'z.xhtml', n, 'Later', 'And so on.' from generate_series(1, 5) n`;
    const noteAbout = async (title: string) => {
      const said = await agentSays(owner, 'save_notes', {
        book_id: library.book,
        edition_id: library.ebook,
        kind: 'summary',
        title,
        markdown: 'Short.',
        from_chapter: 1,
      });
      const [i] = await ctx.sql<{ reaches: number }[]>`
        select reaches from derived_items where title = ${title}`;
      expect(i, said).toBeTruthy();
      return i!.reaches;
    };
    expect(await noteAbout('With theirs')).toBe(1);
    for (const e of [added.audio, added.copy]) await hideEdition(me, e, true);
    expect(await noteAbout('Without')).toBeLessThan(1);
    // And with no text of one's own, there is none.
    for (const e of [library.ebook, library.extra]) await asOwner('DELETE', `/editions/${e}`);
    await ctx.sql`delete from text_segments where edition_id = ${library.audiobook}::uuid`;
    await expect(
      agentSays(owner, 'read_text', { book_id: library.book, chapter: 1 }),
    ).rejects.toThrow('no text to read here');
  });

  it('stays hidden whatever the person who added it does, and hiding is the owner’s alone', async () => {
    await hideEdition(owner.ctx, added.audio, true);
    for (const p of [other, third])
      for (const on of [true, false]) {
        await expect(hideEdition(p.ctx, added.copy, on)).rejects.toThrow('Only the person');
        await expect(hideEdition(p.ctx, added.audio, on)).rejects.toThrow(
          p === other ? 'Only the person' : 'not found',
        );
      }
    await shareEdition(other.ctx, added.audio, false);
    expect((await finds(asOwner, library.book)).files).not.toContain('Pip aloud (hidden)');
    await refused(asOwner('GET', `/editions/${added.audio}`), 404);
    await expect(hideEdition(owner.ctx, added.audio, false)).rejects.toThrow('not found');
    await shareEdition(other.ctx, added.audio, true);
    expect((await finds(asThird, library.book)).files).not.toContain('Pip aloud');
    expect((await finds(asOwner, library.book)).files).toContain('Pip aloud (hidden)');
    expect(await finds(asOther, library.book)).toEqual(BEFORE.adder);
    // A hidden file goes along with whoever added it, like any other.
    await stopSharingBook(owner.ctx, library.book);
    await keptWell(await ownBookOf(asOther));
    await ownersAlone();
    await inOnePiece();
  });

  it('is its adder’s to share and to take back, one at a time', async () => {
    const rows = await everyRow();
    for (const p of [owner, third]) {
      await expect(shareEdition(p.ctx, added.copy, false)).rejects.toThrow('Only the person');
      await expect(shareEdition(p.ctx, added.draft, true)).rejects.toThrow('not found');
    }
    // What came with the book goes with it.
    for (const p of [owner, other])
      for (const change of [shareEdition, hideEdition])
        await expect(change(p.ctx, library.ebook, true)).rejects.toThrow('came with the book');
    expect(await everyRow()).toEqual(rows);

    expect(
      await whoHears('edition_changed', () => shareEdition(other.ctx, added.audio, false)),
    ).toEqual(['owner', 'adder', 'reader']);
    const now = await all();
    expect(now.adder).toEqual(BEFORE.adder);
    expect(now.reader).toEqual(without('reader', 'Pip aloud', 2, { made: made('reader', 2, 1) }));
    expect(now.owner).toEqual(without('owner', 'Pip aloud', 2, { made: made('owner', 2, 1) }));
    expect(
      await whoHears('edition_changed', () => shareEdition(other.ctx, added.draft, true)),
    ).toEqual(['owner', 'adder', 'reader']);
    expect((await finds(asThird, library.book)).files).toContain('Pip’s draft');
  });

  it('doesn’t say what it was made from, when that is private', async () => {
    const reading = await addTo(asOther, library.book, 'f.mp3', 'Draft aloud', {
      sourceEditionId: added.draft,
    });
    await shareEdition(other.ctx, reading, true);
    expect((await asOther('GET', `/editions/${reading}`)).sourceEditionId).toBe(added.draft);
    expect((await asThird('GET', `/editions/${added.audio}`)).sourceEditionId).toBe(library.ebook);
    for (const as of [asOwner, asThird]) {
      expect((await as('GET', `/editions/${reading}`)).sourceEditionId).toBeUndefined();
      expect(JSON.stringify(await as('GET', `/books/${library.book}`))).not.toContain(added.draft);
    }
  });

  it('goes for everyone when whoever added it removes it, and leaves what others wrote', async () => {
    const before = (await everything(ids.other)).editions;
    expect(
      await whoHears('edition_removed', () => asOther('DELETE', `/editions/${added.audio}`)),
    ).toEqual(['owner', 'adder', 'reader']);
    await inOnePiece();
    expect((await everything(ids.other)).editions).toBe(before);
    const now = await all();
    // (Their own notes about that file go with it, as they do on one's own book.)
    const notes = (m: string[]) => m.filter((t) => t !== 'Pip’s notes');
    expect(now).toEqual({
      owner: without('owner', 'Pip aloud', 2, { made: notes(made('owner', 2, 1)) }),
      adder: without('adder', 'Pip aloud', 2, { made: notes(made('adder', 2, 1)) }),
      reader: without('reader', 'Pip aloud', 2, { made: notes(made('reader', 2, 1)) }),
    });
    const left = await asOwner('GET', `/derived/${added.owners.notes}`);
    expect(left).toMatchObject({ sources: [], scope: { chapter: 'One' } });
    expect(left.scope.editionId).toBeUndefined();
    // A private one is nobody else's news.
    expect(
      await whoHears('edition_removed', () => asOther('DELETE', `/editions/${added.draft}`)),
    ).toEqual(['adder']);
  });

  it('stays when the book’s owner removes the edition it was made from', async () => {
    await asOwner('DELETE', `/editions/${library.ebook}`);
    await inOnePiece();
    const now = await finds(asOther, library.book);
    expect(now).toMatchObject({
      files: BEFORE.adder.files.filter((f) => f !== NIGHTS),
      // Theirs with their copy, and the owner's with it.
      pairs: 2,
      cards: BEFORE.adder.cards,
      places: { 'Pip aloud': 0.2, 'Pip’s draft': 0.5 },
    });
    expect(now.made).toEqual(expect.arrayContaining(['Pip’s notes', 'Pip’s thoughts']));
    expect(await asOther('GET', `/derived/${added.notes}`)).toMatchObject({
      sources: [added.audio],
      scope: { editionId: added.audio },
    });
    expect((await asOther('GET', `/editions/${added.audio}`)).sourceEditionId).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------- joined and split

describe('when its owner joins the book with another', () => {
  const join = (into: string, from: string, as = 'full') =>
    asOwner('POST', `/books/${into}/merge`, { bookIds: [from], as });

  it('that is shared as well, everything goes along and stays whose it was', async () => {
    await shareBook(owner.ctx, library.other);
    await addTo(asOther, library.other, 'g.epub', 'Pip’s days');
    await hideEdition(owner.ctx, added.copy, true);
    expect(await whoHears('books_merged', () => join(library.other, library.book))).toEqual([
      'owner',
      'adder',
      'reader',
    ]);
    await inOnePiece();
    await shareEdition(other.ctx, added.audio, true);
    await hideEdition(owner.ctx, added.copy, false);
    const now = await all(library.other);
    const choices = { chosen: [] };
    expect(now).toEqual({
      owner: { ...BEFORE.owner, ...choices, files: [...BEFORE.owner.files, DAYS].sort() },
      adder: {
        ...BEFORE.adder,
        ...choices,
        files: [...BEFORE.adder.files, DAYS, 'Pip’s days'].sort(),
      },
      reader: { ...BEFORE.reader, ...choices, files: [...BEFORE.reader.files, DAYS].sort() },
    });
    expect(await finds(asOther, library.book)).toBe('404');
    expect((await shelfOf(asOther)).decks).toEqual([[DAYS, 2]]);
    await refused(asOther('DELETE', `/editions/${library.ebook}`), 403);
    await asOther('PATCH', `/editions/${added.audio}`, { title: 'Mine still' });
    // Taken along later, it's no longer a part of the owner's old book that could be made one again.
    await stopSharingBook(owner.ctx, library.other);
    await inOnePiece();
    const { editions } = await asOther('GET', `/books/${await ownBookOf(asOther, DAYS)}`);
    expect(editions.map((e: any) => [e.title, e.wasBook])).toEqual([
      ['Pip’s copy', undefined],
      ['Pip’s draft', undefined],
      ['Pip’s days', undefined],
      ['Mine still', undefined],
    ]);
  });

  it('files of the same name in both keep apart', async () => {
    await shareBook(owner.ctx, library.other);
    await addTo(asOwner, library.other, 'c.epub', 'Pip’s copy');
    await join(library.book, library.other);
    expect(
      (await finds(asOther, library.book)).files.filter((f: string) => f === 'Pip’s copy'),
    ).toHaveLength(2);
    await inOnePiece();
  });

  it('as something else than the same book, what others added keeps its title', async () => {
    await shareBook(owner.ctx, library.other);
    await addTo(asOther, library.other, 'g.epub', 'Pip’s days');
    await ctx.sql`update editions set title = 'By file name' where book_id = ${library.other}::uuid and added_by is null`;
    await join(library.book, library.other, 'companion');
    // The owner's only edition goes by the book's title, though someone else had added one that they can't see.
    expect((await finds(asOwner, library.book)).files).toEqual(
      [...BEFORE.owner.files, DAYS].sort(),
    );
    const b = await asOther('GET', `/books/${library.book}`);
    const mine = b.editions.find((e: any) => e.title === 'Pip’s days');
    expect(mine).toMatchObject({ extent: 'companion' });
    await inOnePiece();
  });

  it('that isn’t shared, whoever added something goes on in a book of their own', async () => {
    expect(await whoHears('books_merged', () => join(library.other, library.book))).toEqual([
      'owner',
      'adder',
      'reader',
    ]);
    await inOnePiece();
    await keptWell(await ownBookOf(asOther));
    expect(await finds(asOwner, library.other)).toEqual({
      ...OWNERS_ALONE,
      files: [...CAME, DAYS].sort(),
    });
    for (const book of [library.book, library.other])
      for (const as of [asOther, asThird]) expect(await finds(as, book)).toBe('404');
    expect((await shelfOf(asThird)).books).toEqual([]);
  });

  it('isn’t kept from it by someone else’s job, which goes on in the joined book', async () => {
    await shareBook(owner.ctx, library.other);
    const job = await waitingJob('add_edition', library.book);
    await join(library.other, library.book);
    await runLibraryJob(system(ctx), job);
    expect(await outcome(job)).toMatchObject({ status: 'done', book_id: library.other });
    expect((await finds(asOther, library.other)).files).toContain('From a job');
    await inOnePiece();
  });
});

describe('when an edition becomes a book of its own', () => {
  it('whoever added it takes it out, with what goes with it, and nobody else loses anything of theirs', async () => {
    expect(
      await whoHears('edition_separated', () =>
        asOther('POST', `/editions/${added.audio}/separate`),
      ),
    ).toEqual(['owner', 'adder', 'reader']);
    await inOnePiece();
    const book = await ownBookOf(asOther, 'Pip aloud');
    expect(await finds(asOther, book)).toEqual({
      files: ['Pip aloud'],
      made: ['Pip’s notes', 'Transcript'],
      pairs: 0,
      cards: [],
      places: { 'Pip aloud': 0.2 },
      chosen: [],
      shelves: [],
    });
    const b = await asOther('GET', `/books/${book}`);
    expect(b.authors.map((a: any) => a.name)).toEqual([`${MARK} Author`]);
    for (const as of [asOwner, asThird]) {
      expect(await finds(as, book)).toBe('404');
      await refused(as('GET', `/editions/${added.audio}`), 404);
      await refused(as('GET', `/derived/${added.notes}`), 404);
    }
    const now = await all();
    expect(now.owner).toMatchObject({
      files: [...CAME, 'Pip’s copy'].sort(),
      pairs: 2,
      cards: BEFORE.owner.cards,
      places: { [NIGHTS]: 0.4, [`${MARK} Nights by ear`]: 0.4 },
    });
    expect(now.owner.made).toContain('About Pip’s reading');
    expect(now.adder).toMatchObject({ cards: BEFORE.adder.cards, chosen: [NIGHTS] });
    expect(now.reader).toMatchObject({ places: { [NIGHTS]: 0.8 }, chosen: [] });
    const text = JSON.stringify([
      await asOwner('GET', `/derived/${added.owners.notes}`),
      await asOwner('GET', `/decks/${library.deck}`),
      await asOwner('GET', `/books/${library.book}`),
    ]);
    expect(text).not.toContain(added.audio);
    // Their own card still leads to it.
    const { cards } = await asOther('GET', `/decks/${added.deck}`);
    expect(cards.find((c: any) => c.id === added.cards.heard).source.locator).toEqual(
      at(added.audio),
    );
    // What they had shared on the old book isn't on the new one: they share it again if they want to.
    await shareBook(other.ctx, book);
    expect(await finds(asThird, book)).toMatchObject({
      made: ['Transcript'],
      places: { 'Pip aloud': 0.9 },
    });
  });

  it('a private one leaves without a word to anyone, and without a trace on the book', async () => {
    const before = await everything(ids.other);
    expect(
      await whoHears('edition_separated', () => separateEdition(other.ctx, added.draft)),
    ).toEqual(['adder']);
    expect(await everything(ids.other)).toEqual(before);
    await inOnePiece();
  });

  it('the owner takes out one that came with the book, and what others wrote about it stays', async () => {
    const { id: book } = await asOwner('POST', `/editions/${library.ebook}/separate`);
    await inOnePiece();
    expect(await finds(asOwner, book)).toMatchObject({
      files: [NIGHTS],
      places: { [NIGHTS]: 0.4 },
    });
    for (const as of [asOther, asThird]) expect(await finds(as, book)).toBe('404');
    const now = await all();
    expect(now.adder).toMatchObject({
      files: BEFORE.adder.files.filter((f) => f !== NIGHTS),
      cards: BEFORE.adder.cards,
      places: { 'Pip aloud': 0.2, 'Pip’s draft': 0.5 },
      chosen: ['Pip aloud'],
      pairs: 2,
    });
    expect(now.adder.made).toEqual(expect.arrayContaining(['Pip’s notes', 'Pip’s thoughts']));
    const text = JSON.stringify([
      await asOther('GET', `/books/${library.book}`),
      await asOther('GET', `/decks/${added.deck}`),
    ]);
    expect(text).not.toContain(library.ebook);
    // Shared, it finds everyone where they were.
    await shareBook(owner.ctx, book);
    expect((await finds(asThird, book)).places).toEqual({ [NIGHTS]: 0.8 });
    expect((await finds(asOther, book)).places).toEqual({ [NIGHTS]: 0.6 });
  });
});

// ---------------------------------------------------------------------------- jobs

/** A file of the other person's that waits to be added, as the API leaves it. */
async function waitingJob(op: 'add_edition' | 'add_chapter_audio', target: string) {
  const req = { provenance: { madeBy: 'owner' }, title: 'From a job' };
  const work =
    op === 'add_edition'
      ? {
          op,
          bookId: target,
          req: { ...req, files: [{ upload: await sendEpub(asOther, 'From a job') }] },
        }
      : {
          op,
          editionId: target,
          req: { segments: [{ upload: await sendSound() }], provenance: { madeBy: 'owner' } },
        };
  const [j] = await ctx.sql<{ id: string }[]>`
    insert into jobs (kind, status, label, payload, user_id, book_id) values ('import', 'queued', 'Adding a file',
      ${ctx.sql.json({ work } as never)}, ${ids.other}::uuid, ${library.book}::uuid) returning id`;
  return j!.id;
}
const sendSound = async () =>
  (await asOther('POST', '/uploads?name=more.mp3', sound(ctx.config.workDir, 'More'))).id as string;
const outcome = async (id: string) =>
  (await ctx.sql`select status, error, book_id from jobs where id = ${id}::uuid`)[0];

/** Wait until this many are waiting for a lock. */
const waiting = (n: number) =>
  vi.waitFor(
    async () => {
      const [r] = await ctx.sql<{ n: number }[]>`
        select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      expect(r!.n).toBe(n);
    },
    { timeout: 20_000, interval: 20 },
  );
/** Do these at once, with the book held until each of them waits for it, in this order. */
async function inTurn(...work: (() => Promise<unknown>)[]) {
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

describe('a job of someone who is just adding a file', () => {
  it('that hasn’t started goes on in the book of their own', async () => {
    const job = await waitingJob('add_edition', library.book);
    await stopSharingBook(owner.ctx, library.book);
    const book = await ownBookOf(asOther);
    expect(await outcome(job)).toMatchObject({ status: 'queued', book_id: book });
    await runLibraryJob(system(ctx), job);
    expect(await outcome(job)).toEqual({ status: 'done', error: null, book_id: book });
    expect((await finds(asOther, book)).files).toEqual([...KEPT.files, 'From a job'].sort());
    await inOnePiece();
  });

  it.each(['first', 'last'])(
    'running when the book stops being shared, and done %s',
    async (when) => {
      const job = await waitingJob('add_edition', library.book);
      const run = () => runLibraryJob(system(ctx), job);
      const stop = () => stopSharingBook(owner.ctx, library.book);
      await (when === 'first' ? inTurn(run, stop) : inTurn(stop, run));
      const book = await ownBookOf(asOther);
      expect(await outcome(job)).toEqual({ status: 'done', error: null, book_id: book });
      expect((await finds(asOther, book)).files).toEqual([...KEPT.files, 'From a job'].sort());
      await ownersAlone();
      await inOnePiece();
    },
  );

  it('is enough for a book of their own', async () => {
    await ctx.sql`update jobs set status = 'done' where user_id = ${ids.other}::uuid`;
    const [upload] = [await sendEpub(asThird, 'Daggoo’s')];
    const work = {
      op: 'add_edition',
      bookId: library.book,
      req: { files: [{ upload }], provenance: { madeBy: 'owner' } },
    };
    const [j] = await ctx.sql<{ id: string }[]>`
      insert into jobs (kind, status, label, payload, user_id, book_id) values ('import', 'queued', 'Adding a file',
        ${ctx.sql.json({ work } as never)}, ${ids.third}::uuid, ${library.book}::uuid) returning id`;
    await stopSharingBook(owner.ctx, library.book);
    await runLibraryJob(system(ctx), j!.id);
    expect(await outcome(j!.id)).toMatchObject({
      status: 'done',
      book_id: await ownBookOf(asThird),
    });
    await inOnePiece();
  });

  it('adding chapter audio to their file finds it where it went', async () => {
    for (const first of ['job', 'stop']) {
      await gather().then((a) => (added = a));
      const job = await waitingJob('add_chapter_audio', added.audio);
      const run = () => runLibraryJob(system(ctx), job);
      const stop = () => stopSharingBook(owner.ctx, library.book);
      await (first === 'job' ? inTurn(run, stop) : inTurn(stop, run));
      expect(await outcome(job)).toMatchObject({ status: 'done', error: null });
      expect((await asOther('GET', `/editions/${added.audio}`)).files).toHaveLength(2);
      await inOnePiece();
    }
  });

  it('fails without harm when the book is in the trash, and the file can be used again', async () => {
    const job = await waitingJob('add_edition', library.book);
    // (Nobody else's job keeps an owner from their own book, or shows to them.)
    await asOwner('DELETE', `/books/${library.book}`);
    const [before] = [await everything('00000000-0000-0000-0000-000000000000')];
    await runLibraryJob(system(ctx), job);
    expect(await outcome(job)).toMatchObject({ status: 'failed', error: 'Book not found.' });
    const { jobs: _j, ...rest } = await everything('00000000-0000-0000-0000-000000000000');
    const { jobs: _b, ...was } = before;
    expect(rest).toEqual(was);
    await filesAreRight();
    const [{ payload }] = (await ctx.sql`select payload from jobs where id = ${job}::uuid`) as any;
    await asOwner('POST', `/trash/${library.book}/restore`);
    const again = (title: string) =>
      asOther('POST', `/books/${library.book}/editions`, { files: payload.work.req.files, title });
    await again('After all');
    // Once it's added, it isn't kept a second time.
    await refused(again('And again'), 404);
    expect((await finds(asOther, library.book)).files).toContain('After all');
    await inOnePiece();
  });

  it('doesn’t show to the book’s owner, or keep them from changing their own files', async () => {
    const job = await waitingJob('add_edition', library.book);
    expect((await asOwner('GET', `/books/${library.book}`)).jobs).toEqual([]);
    expect((await asOther('GET', `/books/${library.book}`)).jobs).toHaveLength(1);
    await asOwner('DELETE', `/editions/${library.extra}`);
    // One's own does.
    await expect(asOther('DELETE', `/editions/${added.audio}`)).rejects.toThrow(
      /^409 .*in progress/,
    );
    await runLibraryJob(system(ctx), job);
    await asOther('DELETE', `/editions/${added.audio}`);
    await inOnePiece();
  });
});

describe('two at once', () => {
  it('a card, notes or a file added while the book stops being shared is never lost', async () => {
    const card = () =>
      asOther('POST', '/cards', { bookId: library.book, question: 'Just now?', answer: 'Yes' });
    const note = () =>
      asOther('POST', `/books/${library.book}/derived`, {
        kind: 'summary',
        title: 'Just now',
        format: 'markdown',
        body: 'Short.',
        provenance: { madeBy: 'owner' },
      });
    const stop = () => stopSharingBook(owner.ctx, library.book);
    const seen = async () => finds(asOther, await ownBookOf(asOther));
    // Saved first, it goes along. Too late, they are told, and nothing is left on the owner's book.
    for (const [work, where, what] of [
      [card, 'cards', 'Just now?'],
      [note, 'made', 'Just now'],
    ] as const) {
      const [first] = await inTurn(work, stop);
      expect(first).toMatchObject({ id: expect.any(String) });
      expect((await seen())[where]).toContain(what);
      await inOnePiece();
      added = await gather();
      const [, late] = await inTurn(stop, work);
      expect(String(late)).toMatch(/404 .*Book not found/);
      expect((await seen())[where]).not.toContain(what);
      await inOnePiece();
      added = await gather();
    }
  });

  it('a file its adder removes while the book stops being shared is gone, and only that', async () => {
    const remove = () => asOther('DELETE', `/editions/${added.audio}`);
    const stop = () => stopSharingBook(owner.ctx, library.book);
    for (const work of [
      [remove, stop],
      [stop, remove],
    ]) {
      await inTurn(...work);
      const { files } = await finds(asOther, await ownBookOf(asOther));
      expect(files).toEqual(KEPT.files.filter((f: string) => f !== 'Pip aloud'));
      await inOnePiece();
      added = await gather();
    }
  });

  it('an edition taken out twice, or both of a book’s at once, moves once and leaves the book one', async () => {
    const split = (id: string) => () => asOwner('POST', `/editions/${id}/separate`, {});
    const own = async () =>
      (
        await ctx.sql<{ id: string }[]>`
          select id from editions where book_id = ${library.book}::uuid and added_by is null order by id`
      ).map((e) => e.id);
    const all = await own();
    expect(all.length).toBeGreaterThan(2);
    const [once, again] = await inTurn(split(all[0]!), split(all[0]!));
    expect(once).toMatchObject({ id: expect.any(String) });
    expect(String(again)).toMatch(/409 .*just moved/);
    for (const id of all.slice(1, -2)) await split(id)();
    const [a, b] = all.slice(-2) as [string, string];
    expect(await own()).toEqual([a, b]);
    // Each of the two was not the last when it was asked for. The second one is when its turn comes.
    const [first, last] = await inTurn(split(a), split(b));
    expect(first).toMatchObject({ id: expect.any(String) });
    expect(String(last)).toMatch(/409 .*only edition/);
    expect(await own()).toEqual([b]);
    await inOnePiece();
  });

  it('a file made from one that leaves the book just then is added without that link', async () => {
    const from = await addTo(asOwner, library.book, 's.epub', 'Source');
    const [, aloud] = await inTurn(
      () => asOwner('POST', `/editions/${from}/separate`, {}),
      () => addTo(asOwner, library.book, 'n.mp3', 'Source aloud', { sourceEditionId: from }),
    );
    const [e] = await ctx.sql<{ book_id: string; source_edition_id: string | null }[]>`
      select book_id, source_edition_id from editions where id = ${aloud as string}::uuid`;
    expect(e).toEqual({ book_id: library.book, source_edition_id: null });
    await inOnePiece();
  });

  it('a book restored just before it would be deleted for good stays', async () => {
    await asOwner('DELETE', `/books/${library.book}`);
    const restore = () => asOwner('POST', `/trash/${library.book}/restore`);
    const [, gone] = await inTurn(restore, () => asOwner('DELETE', `/trash/${library.book}`));
    expect(String(gone)).toMatch(/404 .*isn’t in the trash/);
    expect(await all()).toEqual(BEFORE);
    await inOnePiece();
  });
});
