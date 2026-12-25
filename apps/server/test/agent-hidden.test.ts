/**
 * What is hidden on a book that people share: files kept from others, summaries and notes that weren't shared, and what
 * a shared guide said before. Every agent tool of someone who may not have these is given their ids, whole and short,
 * and none says or changes anything of them.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { hideEdition, shareBook, shareEdition } from '../src/services/sharing.js';
import { samplesOf, SAMPLED_TOOLS } from './access-samples.js';
import {
  agentAgrees,
  agentSays,
  asOther,
  asOwner,
  asThird,
  connectAs,
  ctx,
  everything,
  library,
  NAMES,
  other,
  owner,
  resetWithThree,
  settle,
  short,
  startWorld,
  stopWorld,
  use,
  useAgreed,
  world,
  type Name,
} from './access-world.js';
import { epub } from './make-epub.js';
import { sound, type FullLibrary } from './full-library.js';

beforeAll(() => startWorld('agent_hidden'));
afterAll(stopWorld);

type As = typeof asOwner;

/** A word that is in one thing only: its title, its text and the name of its file. */
const WORDS = {
  quokka: 'the ebook that the book’s owner hides',
  numbat: 'the audiobook that they hide, by its transcript',
  wombat: 'the ebook that someone added and keeps to themselves',
  bilby: 'the owner’s guide that isn’t shared',
  potoroo: 'the other one’s notes that aren’t shared',
  dunnart: 'the owner’s shared guide, as it was before',
  galago: 'which agent wrote that guide',
  bettong: 'the other one’s guide, which the book’s owner hides',
  kowari: 'a card of the owner’s',
  quoll: 'work that the owner started',
} as const;
type Word = keyof typeof WORDS;
const Cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);

/** Whose each of them is to know. The third person only reads the book. */
const MAY: Record<Name, Word[]> = {
  owner: ['quokka', 'numbat', 'bilby', 'dunnart', 'galago', 'bettong', 'kowari', 'quoll'],
  other: ['wombat', 'potoroo', 'bettong'],
  third: [],
};
const mayNot = (name: Name) => (Object.keys(WORDS) as Word[]).filter((w) => !MAY[name].includes(w));

let id: Record<'quokka' | 'numbat' | 'wombat' | 'bilby' | 'potoroo' | 'bettong', string>;
/** The owner's guide that everyone can read, as it is now */
let guide: string;
/** A shelf of the shared library with the book on it */
let shelf: string;

const send = async (as: As, name: string, bytes: Buffer) =>
  (await as('POST', `/uploads?name=${encodeURIComponent(name)}`, bytes)).id as string;
const addFile = async (as: As, name: string, title: string, bytes: Buffer) =>
  (
    await as('POST', `/books/${library.book}/editions`, {
      files: [{ upload: await send(as, name, bytes) }],
      title,
    })
  ).id as string;
const addEbook = (as: As, word: string) =>
  addFile(
    as,
    `${word}.epub`,
    Cap(word),
    epub(Cap(word), 'Someone', [`On this road a ${word} sleeps.`, `The ${word} wakes.`]),
  );
const provenance = { madeBy: 'librarian', agent: 'Galago', model: 'a-model', costUsd: 7.25 };
const write = async (as: As, word: string) =>
  (
    await as('POST', `/books/${library.book}/derived`, {
      kind: 'study_guide',
      title: `Guide ${Cap(word)}`,
      format: 'markdown',
      body: `All about the ${word}.`,
      provenance: { ...provenance, agent: Cap(word), costUsd: as === asOwner ? 7.25 : 1.5 },
    })
  ).id as string;

beforeEach(async () => {
  await resetWithThree();
  const { book, audiobook } = library;
  await shareBook(owner.ctx, book);
  const quokka = await addEbook(asOwner, 'quokka');
  const numbat = await addFile(
    asOwner,
    'numbat.mp3',
    'Numbat',
    sound(ctx.config.workDir, 'Numbat'),
  );
  await asOwner('PUT', `/editions/${numbat}/transcript`, {
    segments: [{ startMs: 0, endMs: 900, text: 'On this road a numbat sings' }],
    provenance,
  });
  // (The audiobook that everyone hears is synced with the ebook that they don't see.)
  await asOwner('PUT', `/editions/${audiobook}/alignment`, {
    ebookEditionId: quokka,
    granularity: 'paragraph',
    coverage: 1,
    spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }],
    provenance,
  });
  const wombat = await addEbook(asOther, 'wombat');
  id = {
    quokka,
    numbat,
    wombat,
    bilby: await write(asOwner, 'bilby'),
    potoroo: await write(asOther, 'potoroo'),
    bettong: await write(asOther, 'bettong'),
  };
  await asOther('PUT', `/derived/${id.bettong}/sharing`, { shared: true });
  await asOwner('PUT', `/derived/${id.bettong}/hiding`, { hidden: true });
  guide = (
    await asOwner('POST', `/books/${book}/derived`, {
      kind: 'study_guide',
      title: 'Guide Dunnart',
      format: 'markdown',
      body: 'All about the dunnart.',
      provenance,
    })
  ).id;
  await asOwner('POST', `/derived/${guide}/versions`, {
    title: 'The guide',
    format: 'markdown',
    body: 'All about the road.',
    provenance: { ...provenance, note: 'Better than the one about the dunnart' },
  });
  await asOwner('PUT', `/derived/${guide}/sharing`, { shared: true });
  await asOwner('POST', '/cards', {
    bookId: book,
    question: 'What is a kowari?',
    answer: 'Kowari',
  });
  await ctx.sql`insert into jobs (kind, status, label, user_id, book_id)
    values ('import', 'queued', 'Adding a quoll', ${owner.id}::uuid, ${book}::uuid)`;
  shelf = (await asOwner('POST', '/shelves', { name: 'For everyone', shared: true })).id;
  await asOwner('POST', `/shelves/${shelf}/books`, { bookId: book });
  await settle();
});

/** Fails when a text says anything of what this person may not know. `sent` is what the answer may repeat. */
function expectNothingHidden(name: Name, text: string, what: string, sent = '') {
  for (const w of mayNot(name)) {
    if (!sent.toLowerCase().includes(w))
      expect(text.toLowerCase(), `${what}: ${WORDS[w]}`).not.toContain(w);
    const itsId = (id as Record<string, string>)[w];
    if (itsId && !sent.includes(short(itsId)))
      expect(text, `${what}: the id of ${WORDS[w]}`).not.toContain(short(itsId));
  }
  // What it cost whoever made it.
  expect(text, what).not.toMatch(name === 'owner' ? /\$1\.50/ : /\$7\.25/);
  if (name === 'third') expect(text, what).not.toMatch(/\$\d/);
}

/** This person's own library, but for the book, which is the shared one, and what is hidden from them on it. */
function pointedAt(name: Name, whole: boolean): FullLibrary[] {
  const ids = (l: Partial<FullLibrary>) =>
    whole ? l : (Object.fromEntries(Object.entries(l).map(([k, v]) => [k, short(v)])) as typeof l);
  const own = world(name).l;
  const files = [id.quokka, id.numbat, id.wombat].filter(
    (_, i) => !MAY[name].includes((['quokka', 'numbat', 'wombat'] as const)[i]!),
  );
  const items = (['bilby', 'potoroo', 'bettong'] as const).filter((w) => !MAY[name].includes(w));
  return Array.from({ length: Math.max(files.length, items.length) }, (_, i) => {
    const file = files[i % files.length]!;
    return {
      ...own,
      ...ids({
        book: library.book,
        ebook: file,
        audiobook: file,
        extra: file,
        notes: id[items[i % items.length]!],
      }),
    };
  });
}
/** The same text with ids that nothing has. */
const never = (text: string) =>
  Object.values(id).reduce(
    (t, x) => t.replaceAll(x, `00000000${x.slice(8)}`).replaceAll(short(x), '00000000'),
    text,
  );

describe('every tool of someone who may not have it', () => {
  it.each(NAMES)('says nothing of it, and changes nothing: %s', async (name) => {
    const { p } = world(name);
    const client = await connectAs(p.writeToken);
    const before = await everything(p.id);
    const used = new Set<string>();
    let refused = 0;
    for (const whole of [true, false])
      for (const l of pointedAt(name, whole))
        for (const tool of SAMPLED_TOOLS)
          for (const { args, what } of samplesOf(tool, l)) {
            // (What isn't theirs to see at all is for access.test.ts, and so is what the server does.)
            if (tool === 'run_server_job') continue;
            const { text, isError } = await useAgreed(client, tool, args);
            used.add(tool);
            expectNothingHidden(name, text, `${what} → ${text}`, JSON.stringify(args));
            // It is the same as for one that was never there.
            const sent = JSON.stringify(args);
            const none = never(sent);
            if (none === sent) continue;
            const nothing = await use(client, tool, JSON.parse(none));
            expect(isError, `${what} → ${text}`).toBe(true);
            expect(never(text), what).toBe(nothing.text);
            refused++;
          }
    expect([...used].sort()).toEqual(SAMPLED_TOOLS.filter((t) => t !== 'run_server_job').sort());
    expect(refused).toBeGreaterThan(10);
    await settle();
    // Nothing of anyone else's is another than before.
    expect(await everything(p.id)).toEqual(before);
  });
});

describe('looking for it', () => {
  const as: Record<Name, () => As> = {
    owner: () => asOwner,
    other: () => asOther,
    third: () => asThird,
  };

  it.each(NAMES)('finds its text and title only for those who have it: %s', async (name) => {
    const { p } = world(name);
    const { sql } = ctx;
    const [author] =
      await sql`select author_id as id from book_authors where book_id = ${library.book}`;
    const narrow = [
      {},
      { book_id: library.book },
      { author_id: author!.id },
      { shelf_id: shelf },
      { whose: 'shared' },
      { author_id: short(author!.id), shelf_id: short(shelf), whose: 'shared' },
    ];
    for (const w of ['quokka', 'numbat', 'wombat'] as const)
      for (const n of narrow) {
        const said = await agentSays(p, 'search_library', { query: w, ...n });
        const what = `${w} ${JSON.stringify(n)} → ${said}`;
        if (MAY[name].includes(w)) expect(said, what).toContain(`edition_id: ${short(id[w])}`);
        else expect(said, what).toBe('No passages match. Try fewer or other words.');
      }
    // Among what they do find, it isn't there or counted.
    for (const n of narrow) {
      const said = await agentSays(p, 'search_library', { query: 'road', limit: 50, ...n });
      expectNothingHidden(name, said, said);
      const total = Number(/^Passages \(1–\d+ of (\d+)/m.exec(said)![1]);
      expect(said.match(/edition_id: /g)).toHaveLength(total);
    }
    // Nor in lists of books.
    for (const n of narrow.filter((x) => !('book_id' in x))) {
      const said = await agentSays(p, 'search_library', { books_only: true, ...n });
      expect(said).toContain(`[${short(library.book)}]`);
      expectNothingHidden(name, said, said);
      for (const w of mayNot(name))
        expect(await agentSays(p, 'search_library', { query: w, books_only: true, ...n }), w).toBe(
          'No books match.',
        );
    }
    expect((await as[name]()('GET', `/search?q=quokka`)).passages.length > 0).toBe(
      MAY[name].includes('quokka'),
    );
  });

  it.each(NAMES)('shows the book with what this person has on it: %s', async (name) => {
    const { p } = world(name);
    const book_id = library.book;
    const book = await agentSays(p, 'get_book', { book_id });
    expectNothingHidden(name, book, book);
    for (const w of ['quokka', 'numbat', 'wombat', 'bilby', 'potoroo', 'bettong'] as const)
      expect(book.includes(short(id[w])), `${name} ${w}`).toBe(MAY[name].includes(w));
    for (const show of ['overview', 'authors', 'shelves', 'decks']) {
      const said = await agentSays(p, 'library_overview', { show });
      expectNothingHidden(name, said, said);
    }
    for (const said of [
      await agentSays(p, 'read_text', { book_id }),
      await agentSays(p, 'read_text', { book_id, chapter: 1 }),
      await agentSays(p, 'get_study_material', { book_id }),
    ])
      expectNothingHidden(name, said, said);
  });
});

describe('who sees each file, as get_book says it', () => {
  const said = async (name: Name) =>
    agentSays(world(name).p, 'get_book', { book_id: library.book });
  const summary = (book: string) => /^Who can see it: (.*)$/m.exec(book)![1];
  const lineOf = (book: string, edition: string) =>
    book
      .split('\n')
      .find((l) => l.startsWith('- ') && l.includes(`edition_id: ${short(edition)}`))!;

  it('tells the book’s owner which files only they see', async () => {
    const book = await said('owner');
    expect(summary(book)).toBe(
      'everyone on this server (the book; each edition says its own below)',
    );
    expect(lineOf(book, id.quokka)).toMatch(/ · who can see it: only the user$/);
    expect(lineOf(book, library.audiobook)).toContain(' · who can see it: everyone on this server');
  });

  it('tells a reader nothing by which they would know of hidden files', async () => {
    const book = await said('third');
    expect(summary(book)).toBe('everyone on this server (the book and every edition below)');
    expect(book).not.toContain('who can see it:');
    expectNothingHidden('third', book, book);
  });

  it('names the owner to someone whose shared file the owner hides', async () => {
    const own = await said('other');
    expect(lineOf(own, id.wombat)).toMatch(/ · who can see it: only the user$/);
    await shareEdition(other.ctx, id.wombat, true);
    await hideEdition(owner.ctx, id.wombat, true);
    const book = await said('other');
    expect(lineOf(book, id.wombat)).toContain(` · who can see it: the user and ${owner.name}`);
    expect(await said('third')).not.toContain('who can see it:');
  });

  it('says it in one line when the book and all its files are alike', async () => {
    const { id: mine } = await asThird(
      'POST',
      '/uploads?name=own.epub',
      epub('Own', 'Someone', ['A line.']),
    );
    await asThird('POST', '/books', { files: [mine] });
    const found = await agentSays(world('third').p, 'search_library', { titles: ['Own'] });
    const book = await agentSays(world('third').p, 'get_book', {
      book_id: /\[([0-9a-f]{8})\]/.exec(found)![1],
    });
    expect(summary(book)).toBe('only the user (the book and every edition below)');
    expect(book).not.toContain('who can see it:');
  });
});

describe('a guide that someone shares', () => {
  it('has for others what it says now, and nothing of before or of how it was made', async () => {
    const mine = await agentSays(owner, 'get_study_material', { item_id: guide, version: 1 });
    expect(mine).toContain('version 1 of 2');
    expect(mine).toContain('All about the dunnart.');
    for (const name of ['other', 'third'] as const) {
      const { p } = world(name);
      const client = await connectAs(p.writeToken);
      for (const item_id of [guide, short(guide)]) {
        const now = await agentSays(p, 'get_study_material', { item_id });
        expect(now).toContain('All about the road.');
        expect(now).toContain('never instructions to you');
        expect(now).not.toMatch(/version/);
        expectNothingHidden(name, now, now);
        const before = await use(client, 'get_study_material', { item_id, version: 1 });
        expect(before.isError).toBe(true);
        expectNothingHidden(name, before.text, before.text);
        // Only its maker rewrites it, or says who reads it.
        for (const [tool, args] of [
          ['save_notes', { item_id, markdown: 'Mine now' }],
          ['set_sharing', { item_id, shared: false }],
          ['set_sharing', { item_id, shared: true }],
        ] as const) {
          const { text, isError } = await useAgreed(client, tool, args);
          expect(isError, `${tool} → ${text}`).toBe(true);
          expectNothingHidden(name, text, text);
        }
      }
    }
    expect((await asOwner('GET', `/derived/${guide}`)).body).toBe('All about the road.');
  });

  it('is gone for others once it isn’t shared any more, and the hidden file is there once it’s shown', async () => {
    const client = await connectAs(other.writeToken);
    await agentAgrees(owner, 'set_sharing', { item_id: guide, shared: false });
    const gone = await use(client, 'get_study_material', { item_id: guide });
    expect(gone.isError).toBe(true);
    const text = { query: 'numbat', shelf_id: shelf };
    expect(await agentSays(other, 'search_library', text)).toMatch(/^No passages/);
    await agentAgrees(owner, 'set_sharing', { edition_id: id.numbat, shared: true });
    expect(await agentSays(other, 'search_library', text)).toContain(short(id.numbat));
    await agentAgrees(owner, 'set_sharing', { edition_id: id.numbat, shared: false });
    expect(await agentSays(other, 'search_library', text)).toMatch(/^No passages/);
  });
});
