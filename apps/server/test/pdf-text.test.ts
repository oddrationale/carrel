/** The text of PDFs: chapters or groups of pages, read in the background, and found and read like an ebook's. */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
// @ts-expect-error -- plain JavaScript, shared with the reader's own tests
import { makePdf, stripes } from '../../../packages/reader/test/make-pdf.mjs';
import { moveToBucket } from '../src/services/storage.js';
import { NO_PDF_TEXT } from '../src/services/text.js';
import { PARSE_LIMITS, parseFile, TooBigError } from '../src/worker/parse.js';
import { readPdfs, startPdfReading } from '../src/worker/pdf-reading.js';
import type { PdfText } from '../src/worker/pdf-text.js';
import {
  agentSays,
  asOther,
  asOwner,
  connectAs,
  ctx,
  library,
  other,
  owner,
  reset,
  settle,
  startWorld,
  stopWorld,
  use,
} from './access-world.js';
import { FakeS3 } from './fake-s3.js';
import { system } from './people.js';

const LOCKED = path.join(import.meta.dirname, '../../../packages/reader/test/locked.pdf');
const at = (name: string) => path.join(ctx.config.workDir, name);
const save = (name: string, data: Buffer) => {
  writeFileSync(at(name), data);
  return at(name);
};

/** A page with a running header, two paragraphs of its own, and its number. */
const page = (n: number, word = 'lantern') => ({
  lines: [
    'THE LONG WAY ROUND',
    '',
    `On day ${n * 7} the keeper lit the ${word} and looked out over the grey`,
    `water, where nobody had come by since the spring of that year.`,
    '',
    `Then the wind fell, for ${n * 3} hours.`,
    '',
    String(n),
  ],
});
const pages = (count: number) => Array.from({ length: count }, (_, i) => page(i + 1));
const scan = (count: number, stamp: string[] = []) =>
  makePdf({
    pages: Array.from({ length: count }, () => ({ image: stripes(60, 80), lines: stamp })),
  }) as Buffer;

const read = async (name: string, data: Buffer) => {
  const found = await parseFile('pdfText', save(name, data));
  if ('problem' in found) throw new Error(found.problem);
  return found;
};
const chapters = (t: PdfText) => [...new Set(t.segments.map((s) => s.chapterLabel))];
const on = (t: PdfText, n: number) =>
  t.segments.filter((s) => s.spineHref === `#page=${n}`).map((s) => s.text);

beforeAll(() => startWorld('pdf_text'));
afterAll(stopWorld);

describe('what is read from a PDF', () => {
  it('has its paragraphs by page, without running headers and page numbers', async () => {
    const t = await read('plain.pdf', makePdf({ pages: pages(45) }));
    expect(t.pageCount).toBe(45);
    // The first header stays: it could be a title.
    expect(on(t, 1)[0]).toBe('THE LONG WAY ROUND');
    expect(on(t, 7)).toEqual([
      'On day 49 the keeper lit the lantern and looked out over the grey water, where nobody had come by since the spring of that year.',
      'Then the wind fell, for 21 hours.',
    ]);
    // Without a contents list there are no chapters to name.
    expect(chapters(t)).toEqual(['Pages 1–20', 'Pages 21–40', 'Pages 41–45']);
  });

  it('puts words split at the end of a line together, and leaves compounds alone', async () => {
    const lines = [
      'Whoever wrote this well-known book had a remark-',
      'able memory, and kept a journal. It was a well-',
      'known fact at the time.',
      'Question 5',
    ];
    const t = await read('split.pdf', makePdf({ pages: [{ lines }] }));
    expect(on(t, 1)).toEqual([
      'Whoever wrote this well-known book had a remarkable memory, and kept a journal. It was a well-known fact at the time.',
      'Question 5',
    ]);
  });

  it('has the chapters of the contents list, from where on the page they begin', async () => {
    const list = pages(30);
    list[9] = {
      lines: [
        'The last words of',
        'the first chapter.',
        '',
        'Two',
        '',
        'The first words of',
        'the next.',
      ],
    };
    const outline = [
      {
        title: 'Part One',
        page: 3,
        items: [
          { title: 'One', page: 3, items: [{ title: 'A section', page: 4 }] },
          { title: 'Two', page: 10, y: 546 },
        ],
      },
      { title: 'Leads nowhere' },
    ];
    // (Short as it is, the part would do. As one book over all of it, it's left out of the names.)
    const book = await read('outline.pdf', makePdf({ pages: list, outline: [outline[0]] }));
    expect(chapters(book)).toEqual(['Pages 1–2', 'One', 'Two']);
    expect(book.segments.filter((s) => s.spineIndex === 9).map((s) => s.chapterLabel)).toEqual([
      'One',
      'Two',
      'Two',
    ]);
    const parts = await read(
      'parts.pdf',
      makePdf({ pages: pages(100), outline: [...outline, { title: 'Part Two', page: 60 }] }),
    );
    expect(chapters(parts)).toEqual(['Pages 1–2', 'Part One / One', 'Part One / Two', 'Part Two']);
  });

  it('takes a contents list that leads to one place for none', async () => {
    const outline = [
      { title: 'One', page: 1 },
      { title: 'Two', page: 1 },
    ];
    expect(chapters(await read('one.pdf', makePdf({ pages: pages(4), outline })))).toEqual([
      'Pages 1–4',
    ]);
  });

  it('says why there is nothing to read', async () => {
    const problem = async (name: string, data: Buffer) =>
      expect(await parseFile('pdfText', save(name, data)));
    (await problem('scan.pdf', scan(6))).toEqual({ problem: 'no_text' });
    // Neither a stamp on each page nor a page about the scan makes it a book to read.
    const stamped = scan(12, [
      'Digitized for the library of a town by the sea, and not to be sold',
    ]);
    (await problem('stamped.pdf', stamped)).toEqual({ problem: 'no_text' });
    const told = makePdf({
      pages: [page(1), ...Array(12).fill({ image: stripes(9, 9), lines: [] })],
    });
    (await problem('told.pdf', told)).toEqual({ problem: 'no_text' });
    (await problem('locked.pdf', readFileSync(LOCKED))).toEqual({ problem: 'locked' });
    (await problem('bad.pdf', Buffer.from('%PDF-1.7\nnothing'))).toEqual({ problem: 'damaged' });
    const file = save('big.pdf', makePdf({ pages: pages(2) }));
    await expect(parseFile('pdfText', file, { ...PARSE_LIMITS, pdf: 100 })).rejects.toThrow(
      TooBigError,
    );
  });
});

describe('a PDF in the library', () => {
  const { pdf } = PARSE_LIMITS;
  beforeEach(reset);
  afterEach(() => void (PARSE_LIMITS.pdf = pdf));

  const outline = [
    { title: 'Setting out', page: 2 },
    { title: 'Coming home', page: 6 },
  ];
  const novel = () => {
    const list = pages(10);
    list[7] = page(8, 'astrolabe');
    return makePdf({ pages: list, outline }) as Buffer;
  };
  let added = 0;
  /** As a book of its own; or to a book, with what `more` says. */
  const add = async (as: typeof asOwner, data: Buffer, book?: string, more: object = {}) => {
    const { id } = await as(
      'POST',
      `/uploads?name=${encodeURIComponent(`Voyage ${++added}.pdf`)}`,
      data,
    );
    if (!book) {
      const { id: bookId } = (await as('POST', '/books', { files: [id] })).book;
      const { editions } = await as('GET', `/books/${bookId}`);
      return { book: bookId as string, edition: editions[0].id as string };
    }
    const e = await as('POST', `/books/${book}/editions`, {
      files: [{ upload: id }],
      title: 'Voyage',
      ...more,
    });
    return { book, edition: e.id as string };
  };
  const told = async (book_id: string, more: object = {}, p = owner) =>
    (await use(await connectAs(p.writeToken), 'read_text', { book_id, ...more })).text;

  it('is read chapter by chapter, as an EPUB is', async () => {
    const { book, edition } = await add(asOwner, novel());
    expect(await told(book)).toMatch(/hasn’t read the text of this PDF yet/);
    await readPdfs(system(ctx));
    await asOwner('PUT', `/progress/${edition}`, {
      locator: { editionId: edition, href: '#page=3', fraction: 0.2 },
      fraction: 0.2,
      label: 'Page 3',
      clientUpdatedAt: new Date().toISOString(),
    });
    const list = await told(book);
    expect(list).toContain('The reader’s furthest place is 20%.');
    expect(list).toMatch(/^1\. Page 1 · /m);
    expect(list).toMatch(/^2\. Setting out · .* paragraphs · from page 2$/m);
    expect(list).toMatch(/^3\. Coming home · .* · from page 6 · not reached yet$/m);

    const text = await told(book, { chapter: 3, from_paragraph: 2, max_characters: 500 });
    expect(text).toContain('Coming home (chapter 3 of 3), paragraphs 2–');
    expect(text).toContain('/read/' + edition + '?href=%23page%3D6&q=Then');
    expect(text).toContain('The reader hasn’t reached this chapter yet.');
    expect(text).toMatch(/^\[2\] \(page 6\) Then the wind fell/m);
    expect(text).toMatch(/^\[3\] \(page 7\) On day 49/m);
    expect(text).toMatch(/^\[4\] Then the wind fell/m);

    await agentSays(owner, 'add_cards', {
      book_id: book,
      cards: [{ question: 'What was lit?', answer: 'An astrolabe', chapter: 3, paragraph: 5 }],
    });
    const { items } = await asOwner('GET', '/decks');
    const { cards } = await asOwner('GET', `/decks/${items[0].id}`);
    expect(cards[0].source).toEqual({
      label: 'Coming home',
      locator: { editionId: edition, href: '#page=8', para: 0 },
    });
    await agentSays(owner, 'save_notes', {
      book_id: book,
      kind: 'summary',
      title: 'Going',
      markdown: 'They go.',
      from_chapter: 2,
    });
    const { derived } = await asOwner('GET', `/books/${book}`);
    expect(derived[0].scope).toMatchObject({
      chapter: 'Setting out',
      start: { href: '#page=2', fraction: 0.1 },
    });
  });

  it('says that groups of pages are no chapters', async () => {
    const { book } = await add(asOwner, makePdf({ pages: pages(25) }));
    await readPdfs(system(ctx));
    const list = await told(book);
    expect(list).toContain('This PDF has no list of chapters, so these are groups of pages.');
    expect(list).toMatch(/^2\. Pages 21–25 · /m);
    expect(await told(book, { chapter: 1 })).toContain('Pages 1–20 (group of pages 1 of 2)');
    const found = await agentSays(owner, 'search_library', { query: '"On day 161"' });
    expect(found).toContain('Page 23 (group of pages 2, paragraph 5)');
  });

  it('is found by search, at the page', async () => {
    const { book, edition } = await add(asOwner, novel());
    await readPdfs(system(ctx));
    const { passages } = await asOwner('GET', '/search?q=astrolabe&transcripts=true');
    expect(passages).toMatchObject([
      {
        bookId: book,
        editionId: edition,
        chapterLabel: 'Coming home · Page 8',
        href: '#page=8',
        para: 0,
      },
    ]);
    expect(await agentSays(owner, 'search_library', { query: 'astrolabes' })).toMatch(
      /Coming home · Page 8 \(chapter 3, paragraph 5\)[^]*\?href=%23page%3D8&q=On\+day\+56/,
    );
    const inBook = `/search?q=astrolabe&bookId=${book}`;
    expect((await asOwner('GET', `${inBook}&transcripts=true`)).passages).toHaveLength(1);
    // The Android app asks this way for the EPUB that is open, and could not go to a page of a PDF.
    expect(await asOwner('GET', inBook)).toMatchObject({ passages: [], passageTotalsByBook: [] });
  });

  it('is only for whoever sees the file', async () => {
    await asOwner('PUT', `/books/${library.book}/sharing`, { shared: true }).catch(
      () => ctx.sql`update books set shared_at = now() where id = ${library.book}::uuid`,
    );
    // Their own file, on a book that everyone sees.
    const { edition } = await add(asOther, novel(), library.book);
    await readPdfs(system(ctx));
    const finds = async (as: typeof asOwner) =>
      (await as('GET', '/search?q=astrolabe&transcripts=true')).passages.length;
    const books = async (as: typeof asOwner) =>
      (await as('GET', '/library/search-books?q=astrolabe')).total;
    const ask = { edition_id: edition };
    expect([await finds(asOther), await finds(asOwner)]).toEqual([1, 0]);
    expect([await books(asOther), await books(asOwner)]).toEqual([1, 0]);
    expect(await told(library.book, ask, other)).toContain('Coming home');
    expect(await told(library.book, ask)).toMatch(/isn’t part of this book|no edition/i);
    await ctx.sql`update editions set shared_at = now() where id = ${edition}::uuid`;
    expect(await finds(asOwner)).toBe(1);
    await ctx.sql`update editions set hidden_at = now() where id = ${edition}::uuid`;
    expect(await finds(asOwner)).toBe(0);
  });

  it('is never read twice when it has no text, and says what does work', async () => {
    const why = async (data: Buffer) => {
      const { book, edition } = await add(asOwner, data);
      await readPdfs(system(ctx));
      const text = await told(book);
      expect(text).toContain('get_download_links');
      expect(await told(book, { edition_id: edition })).toBe(text);
      return { text, edition };
    };
    const a = await why(scan(3));
    expect(a.text).toContain('Its pages are probably pictures, as in a scan.');
    expect((await why(readFileSync(LOCKED))).text).toContain('locked with a password');
    const cut = novel().subarray(0, 300);
    const [{ id: broken }] = await ctx.sql<[{ id: string }]>`
      update files set rel_path = 'cut.pdf' where edition_id = ${a.edition}::uuid returning edition_id as id`;
    const [{ folder }] = await ctx.sql<[{ folder: string }]>`
      select folder from books b join editions e on e.book_id = b.id where e.id = ${broken}::uuid`;
    writeFileSync(path.join(ctx.config.libraryDir, folder, 'cut.pdf'), cut);
    // (It has its note, so another file in its place isn't looked at.)
    await readPdfs(system(ctx));
    const notes = async () =>
      (await ctx.sql`select value from settings where key = ${NO_PDF_TEXT}`)[0]!.value;
    expect((await notes())[broken]).toBe('no_text');
    await ctx.sql`update settings set value = value - ${broken}::text where key = ${NO_PDF_TEXT}`;
    await readPdfs(system(ctx));
    expect((await notes())[broken]).toBe('damaged');
    PARSE_LIMITS.pdf = 10;
    expect((await why(novel())).text).toContain('too big for Carrel to read its text');
  });

  it('gets its text from the bucket, and is tried again when that failed', async () => {
    const s3 = new FakeS3();
    await s3.start();
    const { edition } = await add(asOwner, novel());
    const inBucket = system({
      ...ctx,
      config: { ...ctx.config, libraryS3: { ...s3.config(), prefix: 'library/' } },
    });
    await settle();
    await moveToBucket(inBucket, { settleMs: -1000 });
    const count = async () =>
      (
        await ctx.sql`select count(*)::int as n from text_segments where edition_id = ${edition}`
      )[0]!.n;
    const kept = new Map(s3.objects);
    s3.objects.clear();
    const later = new Map<string, number>();
    await readPdfs(inBucket, { later });
    expect([...later.keys()]).toEqual([edition]);
    for (const [k, v] of kept) s3.objects.set(k, v);
    // Not at once, and then it goes on by itself.
    await readPdfs(inBucket, { later });
    expect(await count()).toBe(0);
    await readPdfs(inBucket, { later: new Map([[edition, Date.now() - 1]]) });
    expect(await count()).toBeGreaterThan(10);
    s3.server.close();
  });

  it('goes on after a restart with those that are left, also ones from long ago', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++)
      ids.push((await add(asOwner, makePdf({ pages: pages(10 + i), outline }))).edition);
    await ctx.sql`update editions set created_at = '2020-01-01' where id = ${ids[0]!}::uuid`;
    const done = async () =>
      (
        await ctx.sql<{ id: string }[]>`select distinct edition_id as id from text_segments
          where edition_id = any(${ids}::uuid[])`
      ).map((r) => r.id);
    let asked = 0;
    await readPdfs(system(ctx), { stopped: () => asked++ > 0 });
    expect(await done()).toHaveLength(1);
    expect(await done()).not.toContain(ids[0]);
    const worker = startPdfReading(system(ctx));
    await expect.poll(done, { timeout: 30_000 }).toHaveLength(3);
    worker.stop();
    await settle();

    // Going back to 0.18 asks for this, in the wiki's Deploying. The version after it reads them again.
    const rest = async () =>
      (
        await ctx.sql`select count(*)::int as n from text_segments s join editions e on e.id = s.edition_id
          where e.format <> 'pdf'`
      )[0]!.n;
    const before = await rest();
    expect(before).toBeGreaterThan(0);
    await ctx.sql`delete from text_segments s using editions e where e.id = s.edition_id and e.format = 'pdf'`;
    expect([await done(), await rest()]).toEqual([[], before]);
    await readPdfs(system(ctx));
    expect(await done()).toHaveLength(3);
  });

  it('is not put in twice when another worker finishes it first', async () => {
    const { edition } = await add(asOwner, novel());
    let reading!: Promise<void>;
    await ctx.sql.begin(async (tx) => {
      await tx`select 1 from editions where id = ${edition}::uuid for update`;
      reading = readPdfs(system(ctx));
      const waits = async () =>
        (
          await ctx.sql`select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`
        ).length;
      await expect.poll(waits, { timeout: 30_000 }).toBe(1);
      await tx`insert into text_segments (edition_id, spine_index, spine_href, para, chapter_label, text)
        values (${edition}, 0, '#page=1', 0, 'One', 'Read by the other worker.')`;
    });
    await reading;
    expect(
      await ctx.sql`select text from text_segments where edition_id = ${edition}::uuid`,
    ).toEqual([{ text: 'Read by the other worker.' }]);
  });
});
