/**
 * Adding books by sending files, from start to finish, for whoever runs the server and for a member: each
 * kind of file, the same file again, an audiobook joining its ebook, and large work done by a job.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { drawObject, PDFDocument, scale } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { PDF_COVER_LIMITS, readPdfCover } from '../src/worker/parse.js';
import { fillPdfCovers } from '../src/worker/pdf-cover-fill.js';
import { runLibraryJob } from '../src/services/library-jobs.js';
import { withStoredFile } from '../src/services/storage.js';
import { uploadDirOf } from '../src/services/uploads.js';
import { asOther, asOwner, ctx, reset, startWorld, stopWorld } from './access-world.js';
import { epub } from './make-epub.js';
import { system } from './people.js';

let made: string;
beforeAll(async () => {
  made = mkdtempSync(path.join(tmpdir(), 'carrel-adding-'));
  await startWorld('adding_books');
});
afterAll(async () => {
  await stopWorld();
  rmSync(made, { recursive: true, force: true });
});
beforeEach(async () => {
  await reset();
  rmSync(uploadDirOf(ctx), { recursive: true, force: true });
});

/** Audio with a title and author in its tags, as audiobooks have them. */
function audio(file: string, book: string, track: string, pitch: number): Buffer {
  const at = path.join(made, file);
  if (!existsSync(at))
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${pitch}:duration=1`,
      '-ac',
      '1',
      '-b:a',
      '32k',
      '-metadata',
      `album=${book}`,
      '-metadata',
      'artist=Ada Quill',
      '-metadata',
      `title=${track}`,
      at,
    ]);
  return readFileSync(at);
}

async function pdf(title: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]).drawText('First page', { x: 40, y: 500 });
  doc.addPage([600, 400]).drawText('Second page', { x: 40, y: 300 });
  doc.setTitle(title);
  doc.setAuthor('Ada Quill');
  return Buffer.from(await doc.save());
}

describe.each([
  ['whoever runs the server', () => asOwner],
  ['a member', () => asOther],
])('%s adds books', (_who, as) => {
  const send = async (files: [name: string, bytes: Buffer][]) => {
    const ids: string[] = [];
    for (const [name, bytes] of files)
      ids.push((await as()('POST', `/uploads?name=${encodeURIComponent(name)}`, bytes)).id);
    return ids;
  };
  const add = async (...files: [string, Buffer][]) =>
    as()('POST', '/books', { files: await send(files) });
  const editions = async (bookId: string) =>
    (await as()('GET', `/books/${bookId}`)).editions as {
      kind: string;
      format: string;
      files: { name: string }[];
    }[];
  const waiting = () => (existsSync(uploadDirOf(ctx)) ? readdirSync(uploadDirOf(ctx)) : []);

  it('an EPUB, and not the same one again', async () => {
    const file: [string, Buffer] = ['tides.epub', epub('Tide Tables', 'Ada Quill', ['High.'])];
    const { book } = await add(file);
    expect(book).toMatchObject({ title: 'Tide Tables', joined: false });
    expect(await editions(book.id)).toMatchObject([{ kind: 'ebook', format: 'epub' }]);
    expect(waiting()).toEqual([]);
    await expect(add(file)).rejects.toThrow(/409 .*"duplicate"/);
  });

  it('files whose details are far too long, without keeping anyone waiting', async () => {
    const start = performance.now();
    const text = epub('('.repeat(200_000), `Ada ${' '.repeat(200_000)}Quill`, ['Hello there.']);
    const { book } = await add(['long.epub', text]);
    expect(book.title).toBe('('.repeat(500));
    const spoken = audio('long.mp3', `Gull${' '.repeat(100_000)}Songs`, '['.repeat(100_000), 350);
    expect((await add(['long.mp3', spoken])).book.title).toBe('Gull');
    expect(performance.now() - start).toBeLessThan(10_000);
  });

  it('chapter audio whose details are far too long, then and when more is added', async () => {
    const long = 'Tide '.repeat(240);
    writeFileSync(
      path.join(made, 'long.txt'),
      `;FFMETADATA1\ntitle=${long}\nalbum=${long}\n` +
        [0, 1]
          .map(
            (i) =>
              `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${i * 500}\nEND=${i * 500 + 500}\ntitle=${long}\n`,
          )
          .join(''),
    );
    const spoken = (pitch: number) => {
      const at = path.join(made, `chapter-${pitch}.mp3`);
      const input = ['-f', 'lavfi', '-i', `sine=frequency=${pitch}:duration=1`];
      const tags = ['-i', path.join(made, 'long.txt'), '-map_metadata', '1'];
      if (!existsSync(at)) execFileSync('ffmpeg', ['-v', 'error', ...input, ...tags, at]);
      return readFileSync(at);
    };
    const { book } = await add(['tides.epub', epub('Tide Tables', 'Ada Quill', ['High.'])]);
    const [first, second] = await send([
      ['one.mp3', spoken(510)],
      ['two.mp3', spoken(520)],
    ]);
    const edition = await as()('POST', `/books/${book.id}/editions`, {
      files: [{ upload: first }],
      chapterAudio: true,
    });
    await as()('POST', `/editions/${edition.id}/segments`, { segments: [{ upload: second }] });
    const [e] = await ctx.sql`select title, chapters from editions where id = ${edition.id}::uuid`;
    const files =
      await ctx.sql`select title, chapters from files where edition_id = ${edition.id}::uuid`;
    const parts = [...files.flatMap((f) => f.chapters), ...e!.chapters] as { title: string }[];
    const titles = [
      e!.title,
      ...files.map((f) => f.title),
      ...parts.map((c) => c.title),
    ] as string[];
    expect(files).toHaveLength(2);
    expect(titles).toHaveLength(1 + 2 + 4 + 4);
    for (const t of titles) expect(t.length).toBeLessThanOrEqual(500);
    expect(titles.every((t) => t.startsWith('Tide Tide'))).toBe(true);
  });

  it('a title in any alphabet, and details the database can’t hold', async () => {
    const { book } = await add(['night.epub', epub('夜'.repeat(120), 'Ada Quill', ['High.'])]);
    expect(book.title).toBe('夜'.repeat(120));
    const nul = await add(['nul.epub', epub('No\0thing', 'Ada\0 Quill', ['Hel\0lo.'])]);
    expect(nul.book.title).toBe('Nothing');
    expect(waiting()).toEqual([]);
  });

  const coverOf = async (id: string) => {
    const [cover] =
      await ctx.sql`select cover_path, cover_aspect, cover_from from books where id = ${id}::uuid`;
    return cover;
  };

  it('shows the first page of a PDF until an EPUB brings artwork', async () => {
    const { book } = await add(['charts.pdf', await pdf('Sea Charts')]);
    expect(book).toMatchObject({ title: 'Sea Charts', joined: false });
    expect(await editions(book.id)).toMatchObject([{ kind: 'ebook', format: 'pdf' }]);
    expect(await coverOf(book.id)).toMatchObject({
      cover_path: 'cover.jpg',
      cover_from: 'pdf_page',
    });
    expect((await coverOf(book.id))?.cover_aspect).toBeCloseTo(2 / 3);

    const image = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=green:s=400x400',
      '-frames:v',
      '1',
      '-c:v',
      'mjpeg',
      '-f',
      'image2pipe',
      '-',
    ]);
    const [upload] = await send([
      ['charts.epub', epub('Sea Charts', 'Ada Quill', ['Tides.'], image)],
    ]);
    await as()('POST', `/books/${book.id}/editions`, { files: [{ upload }] });
    expect(await coverOf(book.id)).toMatchObject({ cover_from: 'ebook', cover_aspect: 1 });
  });

  it('renders a first page whose image uses JPEG 2000', async () => {
    // A 32 × 48 solid blue JPEG 2000 image generated with ImageMagick.
    const bytes = Buffer.from(
      'AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAMAAAACAAAw8HAAAAAAAPY29scgEAAAAAABAAAACyanAyY/9P/1EALwAAAAAAIAAAADAAAAAAAAAAAAAAACAAAAAwAAAAAAAAAAAAAw8BAQ8BAQ8BAf9SAAwAAAABAQUEBAAB/1wAE0CAiIiQiIiQiIiQiIiQiIiQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAAKwAB/5PP/DAMCT9P3/iQEAGzgICAgICAgICAgICAgICAgP/Z',
      'base64',
    );
    const doc = await PDFDocument.create();
    const page = doc.addPage([32, 48]);
    const image = doc.context.register(
      doc.context.stream(bytes, {
        Type: 'XObject',
        Subtype: 'Image',
        Width: 32,
        Height: 48,
        Filter: 'JPXDecode',
      }),
    );
    page.pushOperators(scale(32, 48), drawObject(page.node.newXObject('Image', image)));
    const { book } = await add(['scan.pdf', Buffer.from(await doc.save())]);
    expect(await coverOf(book.id)).toMatchObject({ cover_from: 'pdf_page' });
  });

  it('adds locked PDFs with the plain cover and refuses broken files', async () => {
    const locked = readFileSync(
      new URL('../../../packages/reader/test/locked.pdf', import.meta.url),
    );
    const { book } = await add(['locked.pdf', locked]);
    expect(await coverOf(book.id)).toMatchObject({ cover_path: null });
    const whole = await pdf('Interrupted Transfer');
    const partial = whole.subarray(0, Math.floor(whole.length / 2));
    await expect(add(['damaged.pdf', partial])).rejects.toThrow(/unreadable/);
  });

  it('fills missing PDF covers in the worker and remembers an unsuccessful draw', async () => {
    const present = await add(['present.pdf', await pdf('Already Covered')]);
    const previous = await coverOf(present.book.id);
    expect(previous?.cover_from).toBe('pdf_page');
    const original = PDF_COVER_LIMITS.ms;
    let missing: string;
    let blankBook: string;
    PDF_COVER_LIMITS.ms = 1;
    try {
      missing = (await add(['missing.pdf', await pdf('Cover To Fill')])).book.id;
      await fillPdfCovers(system(ctx));
      const blank = await PDFDocument.create();
      blank.addPage();
      blankBook = (await add(['blank.pdf', Buffer.from(await blank.save())])).book.id;
    } finally {
      PDF_COVER_LIMITS.ms = original;
    }
    expect(await coverOf(missing)).toMatchObject({ cover_path: null });
    await fillPdfCovers(system(ctx));
    expect(await coverOf(missing)).toMatchObject({ cover_from: 'pdf_page' });
    expect(await coverOf(blankBook)).toMatchObject({ cover_path: null });
    expect(await coverOf(present.book.id)).toEqual(previous);
    const failures = () =>
      ctx.sql`select value, updated_at from settings where key = 'pdfsWithoutCover'`;
    const first = await failures();
    const [file] = await ctx.sql`
      select f.id from files f join editions e on e.id = f.edition_id where e.book_id = ${blankBook}::uuid`;
    expect(first[0]?.value[file!.id]).toBe(true);
    await fillPdfCovers(system(ctx));
    expect(await failures()).toEqual(first);
  });

  it('reopens a PDF at its new path if it moves before the cover is drawn', async () => {
    const { book } = await add(['moving.pdf', await pdf('Moving Cover')]);
    const [file] = await ctx.sql`
      select f.id from files f join editions e on e.id = f.edition_id where e.book_id = ${book.id}::uuid`;
    let moved = false;
    const cover = await withStoredFile(system(ctx), file!.id, async (at) => {
      if (!moved) {
        moved = true;
        renameSync(at, path.join(path.dirname(at), 'moved.pdf'));
        await ctx.sql`update files set rel_path = 'moved.pdf' where id = ${file!.id}::uuid`;
      }
      return readPdfCover(at);
    });
    expect(cover?.aspect).toBeCloseTo(2 / 3);
  });

  it('retries a timed-out draw only a few times', async () => {
    const original = PDF_COVER_LIMITS.ms;
    PDF_COVER_LIMITS.ms = 1;
    try {
      const { book } = await add(['slow.pdf', await pdf('Slow Cover')]);
      const [file] = await ctx.sql`
        select f.id from files f join editions e on e.id = f.edition_id where e.book_id = ${book.id}::uuid`;
      for (const attempts of [1, 2, 3]) {
        await fillPdfCovers(system(ctx));
        const [failure] = await ctx.sql`
          select value->${file!.id}::text as count from settings where key = 'pdfsWithoutCover'`;
        expect(failure?.count).toBe(attempts);
      }
      PDF_COVER_LIMITS.ms = original;
      await fillPdfCovers(system(ctx));
      expect(await coverOf(book.id)).toMatchObject({ cover_path: null });
    } finally {
      PDF_COVER_LIMITS.ms = original;
    }
  });

  it('an audiobook in one M4B', async () => {
    const { book } = await add(['bells.m4b', audio('bells.m4b', 'Harbour Bells', 'All', 300)]);
    expect(book).toMatchObject({ title: 'Harbour Bells', joined: false });
    expect(await editions(book.id)).toMatchObject([{ kind: 'audiobook', format: 'm4b' }]);
  });

  it('an audiobook in several files, as one book with its parts in order', async () => {
    const { book } = await add(
      ['1.mp3', audio('g1.mp3', 'Gull Songs', 'One', 310)],
      ['2.mp3', audio('g2.mp3', 'Gull Songs', 'Two', 320)],
      ['3.mp3', audio('g3.mp3', 'Gull Songs', 'Three', 330)],
    );
    expect(book).toMatchObject({ title: 'Gull Songs', joined: false });
    const [made] = await editions(book.id);
    expect(made!.files.map((f) => f.name)).toEqual(['1.mp3', '2.mp3', '3.mp3']);
  });

  it('an audiobook of a book whose ebook is there already: it joins that book', async () => {
    const { book } = await add([
      'keeper.epub',
      epub('The Lamp Keeper', 'Ada Quill', ['A lamp burned.']),
    ]);
    const heard = await add(['keeper.m4b', audio('keeper.m4b', 'The Lamp Keeper', 'All', 340)]);
    expect(heard.book).toEqual({ id: book.id, title: 'The Lamp Keeper', joined: true });
    expect((await editions(book.id)).map((e) => e.kind).sort()).toEqual(['audiobook', 'ebook']);
  });

  it('many files, which a job adds', async () => {
    const parts: [string, Buffer][] = [];
    for (let i = 1; i <= 11; i++)
      parts.push([`${i}.mp3`, audio(`l${i}.mp3`, 'Long Watch', `Part ${i}`, 400 + i)]);
    const { job, book } = await add(...parts);
    expect(book).toBeUndefined();
    await runLibraryJob(system(ctx), job.id);
    const { items } = await as()('GET', '/jobs');
    const done = (items as { id: string; bookId?: string }[]).find((j) => j.id === job.id)!;
    expect(done).toMatchObject({ status: 'done', bookId: expect.any(String) });
    const [made] = await editions(done.bookId!);
    expect(made).toMatchObject({ kind: 'audiobook' });
    expect(made!.files).toHaveLength(11);
    expect(waiting()).toEqual([]);
  });
});
