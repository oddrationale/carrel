import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import type { BookDetail, CarrelClient, Edition, Progress } from '@carrel/client';
import { afterAll, describe, expect, it } from 'vite-plus/test';
import { epubs, findLayouts, pickAudiobook, pickPdfs, pickReadAlong } from '../src/live/choose.js';
import { borrowSession, howToSignIn } from '../src/live/check.js';
import { isFixedLayout } from '../src/live/epub.js';
import { comparePlaces, formatChange, placesOf } from '../src/live/places.js';
import { fileSessionStore } from '../src/session.js';

const NOW = Date.parse('2026-06-10T12:00:00Z');
const place = (
  editionId: string,
  fraction: number,
  updatedAt = '2026-01-01T00:00:00Z',
): Progress => ({
  editionId,
  locator: { editionId, fraction },
  fraction,
  label: 'Chapter with a telling name',
  updatedAt,
});
const edition = (id: string, more: Partial<Edition> = {}): Edition => ({
  id,
  kind: 'ebook',
  format: 'epub',
  title: id,
  narrators: [],
  sizeBytes: 1000,
  files: [{ id: `f-${id}`, name: 'x', sizeBytes: 1000, mime: 'x', url: `/${id}` }],
  ...more,
});
const audio = (id: string, more: Partial<Edition> = {}) =>
  edition(id, { kind: 'audiobook', format: 'm4b', durationMs: 3_600_000, ...more });
const book = (id: string, editions: Edition[], more: Partial<BookDetail> = {}) =>
  ({ id, title: id, editions, readAlong: null, ...more }) as BookDetail;

describe('comparing saved places', () => {
  const before = placesOf([
    book('a', [edition('a1', { progress: place('a1', 0.5) }), edition('a2')]),
  ]);

  it('finds nothing when nothing changed, whatever the order of the keys', () => {
    const p = place('a1', 0.5);
    const turned = Object.fromEntries(Object.entries(p).reverse()) as Progress;
    const after = placesOf([book('a', [edition('a2'), edition('a1', { progress: turned })])]);
    expect(comparePlaces(before, after, new Set(['a1', 'a2']))).toEqual({ opened: [], others: [] });
  });

  it('finds a moved, a new and an unreadable place in an opened book', () => {
    const moved = placesOf([
      book('a', [
        edition('a1', { progress: place('a1', 0.5, '2026-01-02T00:00:00Z') }),
        edition('a2', { progress: place('a2', 0) }),
      ]),
    ]);
    const { opened } = comparePlaces(before, moved, new Set(['a1', 'a2']));
    expect(opened.map((c) => c.editionId)).toEqual(['a1', 'a2']);
    expect(comparePlaces(before, new Map(), new Set(['a1'])).opened).toHaveLength(1);
  });

  it('only mentions other books', () => {
    const after = placesOf([
      book('a', [edition('a1', { progress: place('a1', 0.6) }), edition('a2')]),
    ]);
    const { opened, others } = comparePlaces(before, after, new Set(['a2']));
    expect(opened).toEqual([]);
    expect(others).toHaveLength(1);
    expect(formatChange(others[0]!)).toBe(
      'a1: 50.00% (2026-01-01T00:00:00Z) → 60.00% (2026-01-01T00:00:00Z)',
    );
  });
});

describe('choosing books', () => {
  const lately = { progress: place('x', 0.3, '2026-06-10T10:00:00Z') };

  it('leaves alone what the owner is reading, when there is another', () => {
    const reading = book('reading', [edition('r1', lately), audio('r2')]);
    const calm = book('calm', [edition('c1'), audio('c2')]);
    expect(epubs([reading, calm], NOW).map((c) => c.book.id)).toEqual(['calm', 'reading']);
    expect(pickAudiobook([reading, calm], NOW)?.book.id).toBe('calm');
    expect(pickAudiobook([reading], NOW)?.book.id).toBe('reading');
  });

  it('takes a few PDFs, quick ones first and what the owner is reading last', () => {
    const pdf = (id: string, more: Partial<Edition> = {}, sizeBytes = 1000) => {
      const e = edition(id, { format: 'pdf', ...more });
      return book(`${id}-book`, [{ ...e, files: [{ ...e.files[0]!, sizeBytes }] }]);
    };
    const books = [
      book('epub', [edition('e1')]),
      pdf('now', lately),
      pdf('large', {}, 200 * 1024 * 1024),
      pdf('part', { extent: 'excerpt' }),
      pdf('a'),
      pdf('b'),
    ];
    const ids = (from: BookDetail[]) => pickPdfs(from, NOW).map((c) => c.edition.id);
    expect(ids(books)).toEqual(['a', 'b', 'large', 'part']);
    expect(ids(books.slice(0, 2))).toEqual(['now']);
    expect(ids(books.slice(0, 1))).toEqual([]);
  });

  it('prefers a narrated book for read-along, with the most text synced', () => {
    const withPair = (id: string, coverage: number, narrated: boolean) => {
      const pair = {
        audioEditionId: `${id}a`,
        ebookEditionId: `${id}e`,
        granularity: 'phrase' as const,
        coverage,
      };
      const voice = narrated ? { narration: { voiceName: 'V' } as Edition['narration'] } : {};
      return book(id, [edition(`${id}e`), audio(`${id}a`, voice)], { readAlongs: [pair] });
    };
    const books = [
      withPair('human', 1, false),
      withPair('part', 0.02, true),
      withPair('ai', 0.9, true),
    ];
    expect(pickReadAlong(books, NOW)?.book.id).toBe('ai');
    expect(pickReadAlong([book('none', [])], NOW)).toBeUndefined();
  });
});

/** A zip file with these texts in it. */
function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(5, 28); // an extra field that the list doesn't have
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    list.push(entry, Buffer.from(name));
    parts.push(local, Buffer.from(name), Buffer.alloc(5), data);
    at += 35 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(Buffer.concat(list).length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...list, end]);
}
const epub = (meta: string, more: Record<string, string> = {}) =>
  zip({
    'pictures.bin': Array.from({ length: 40_000 }, (_, i) => (i * 7919) % 9973).join(),
    'META-INF/container.xml':
      '<rootfiles><rootfile full-path="OPS/book.opf" media-type="x"/></rootfiles>',
    'OPS/book.opf': `<package><metadata>${meta}</metadata></package>`,
    ...more,
  });
const reader = (file: Buffer) => async (start: number, end: number) => file.subarray(start, end);
const FIXED = '<meta property="rendition:layout">pre-paginated</meta>';

describe('fixed layouts', () => {
  it('are told from the package file, reading only a few pieces', async () => {
    const fixed = epub(FIXED);
    let bytes = 0;
    const read = async (start: number, end: number) => {
      const part = fixed.subarray(start, end);
      bytes += part.length;
      return part;
    };
    expect(await isFixedLayout(read, fixed.length)).toBe(true);
    expect(bytes).toBeLessThan(fixed.length + 5000);
    const plain = epub('<meta property="rendition:layout">reflowable</meta>');
    expect(await isFixedLayout(reader(plain), plain.length)).toBe(false);
  });

  it('are also told from a shop’s own file', async () => {
    const old = epub('', {
      'META-INF/com.apple.ibooks.display-options.xml': '<option name="fixed-layout">true</option>',
    });
    expect(await isFixedLayout(reader(old), old.length)).toBe(true);
  });

  it('are looked for until there is one of each, past files that can’t be read', async () => {
    const files: Record<string, Buffer> = { a: Buffer.from('no zip'), b: epub(''), c: epub(FIXED) };
    const books = ['a', 'b', 'c'].map((id) =>
      book(id, [
        edition(id, {
          files: [{ id, name: id, sizeBytes: files[id]!.length, mime: 'x', url: id }],
        }),
      ]),
    );
    const found = await findLayouts(epubs(books, NOW), (url, s, e) => reader(files[url]!)(s, e), {
      atOnce: 1,
    });
    expect(found.ordinary?.book.id).toBe('b');
    expect(found.fixed?.book.id).toBe('c');
    expect(found).toMatchObject({ looked: 3, total: 3, unreadable: 1 });
  });

  it('take the first ordinary one in the order given, not the first one read', async () => {
    const plain = epub('');
    const books = ['a', 'b'].map((id) =>
      book(id, [
        edition(id, { files: [{ id, name: id, sizeBytes: plain.length, mime: 'x', url: id }] }),
      ]),
    );
    const slowFirst = async (url: string, s: number, e: number) => {
      if (url === 'a') await new Promise((r) => setTimeout(r, 30));
      return plain.subarray(s, e);
    };
    const found = await findLayouts(epubs(books, NOW), slowFirst);
    expect(found.ordinary?.book.id).toBe('a');
    expect(found.fixed).toBeUndefined();
  });
});

describe('signing in for the check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'carrel-live-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const config = { url: 'https://x.example', email: 'a@example.com', configDir: dir };
  const server = (signIn?: { password: boolean; email: boolean }) =>
    ({ status: async () => ({ signIn }) }) as unknown as CarrelClient;
  const off = { password: false, email: true };

  it('uses the password where there is one and the server takes it', async () => {
    const login = { email: 'a@example.com', password: 'pw' };
    const withPassword = { ...config, password: 'pw' };
    expect(await howToSignIn(server(), withPassword)).toEqual(login);
    expect(await howToSignIn(server({ ...off, password: true }), withPassword)).toEqual(login);
  });

  it('otherwise the saved session of the admin CLI, and says how to get one', async () => {
    const withPassword = { ...config, password: 'pw' };
    await expect(howToSignIn(server(off), withPassword)).rejects.toThrow('sign-in');
    await expect(howToSignIn(server(), config)).rejects.toThrow('sign-in');
    fileSessionStore(config).save('saved-token');
    expect(await howToSignIn(server(off), withPassword)).toBe('saved-token');
    expect(await howToSignIn(server(), config)).toBe('saved-token');
  });

  it('with the saved session: the guard carries it, nothing printed shows it, and an ended one is said', async () => {
    const borrowed: string[] = [];
    const guard = { borrow: (token: string) => void borrowed.push(token) };
    const secrets: [string, string][] = [];
    const me = async () => ({}) as Awaited<ReturnType<CarrelClient['me']>>;
    await borrowSession('saved-token', { me }, guard, secrets);
    expect(borrowed).toEqual(['saved-token']);
    expect(secrets).toEqual([['saved-token', '<session>']]);
    const ended = { me: () => Promise.reject(new Error('401 saved-token')) };
    const failed = borrowSession('saved-token', ended, guard, []);
    await expect(failed).rejects.toThrow('The saved session has ended');
    await expect(failed).rejects.not.toThrow('saved-token');
  });
});
