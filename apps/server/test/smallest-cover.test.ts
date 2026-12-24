/** The smallest size of a cover: made when it's first asked for, and never an old one or someone else's. */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test';
import { SMALLEST_COVER } from '../src/services/smallest-cover.js';
import { writeCovers } from '../src/worker/import.js';
import { imageAspect } from '../src/worker/media-tools.js';
import {
  app,
  asOwner,
  ctx,
  library,
  other,
  owner,
  reset,
  settle,
  startWorld,
  stopWorld,
} from './access-world.js';

beforeAll(() => startWorld('small_cover'));
afterAll(stopWorld);

const picture = (color: string) =>
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `color=${color}:s=1000x1500:d=1:r=1`,
    '-frames:v',
    '1',
    '-c:v',
    'mjpeg',
    '-f',
    'image2pipe',
    '-',
  ]);
let dir: string;
const inFolder = () => readdirSync(dir).filter((f) => f.startsWith('cover'));
const setCover = async (color: string) => {
  const c = await writeCovers(ctx, dir, { data: picture(color), ext: 'jpg' });
  await ctx.sql`update books set cover_path = ${c!.lg}, cover_sm_path = ${c!.sm}, updated_at = now()
    where id = ${library.book}::uuid`;
};
const ask = async (size: string, p = owner, book = library.book) => {
  const res = await app.request(`/api/v1/books/${book}/cover?size=${size}`, {
    headers: { authorization: `Bearer ${p.session}` },
  });
  return {
    status: res.status,
    type: res.headers.get('content-type'),
    bytes: Buffer.from(await res.arrayBuffer()),
  };
};
const folderOf = async (book: string) => {
  const [b] = await ctx.sql<
    { folder: string }[]
  >`select folder from books where id = ${book}::uuid`;
  return path.join(ctx.config.libraryDir, b!.folder);
};

beforeEach(async () => {
  await reset();
  dir = await folderOf(library.book);
  await setCover('red');
});

describe('the smallest cover', () => {
  it('is made once, when someone first asks, also when many ask at once', async () => {
    expect(inFolder().sort()).toEqual(['cover-sm.jpg', 'cover.jpg']);
    const all = await Promise.all(Array.from({ length: 5 }, () => ask('xs')));
    for (const a of all) {
      expect(a).toMatchObject({ status: 200, type: 'image/webp' });
      expect(a.bytes.equals(all[0]!.bytes)).toBe(true);
    }
    expect(inFolder().sort()).toEqual([SMALLEST_COVER, 'cover-sm.jpg', 'cover.jpg'].sort());
    expect(all[0]!.bytes.subarray(8, 12).toString()).toBe('WEBP');
    expect(await imageAspect(path.join(dir, SMALLEST_COVER))).toBeCloseTo(2 / 3, 2);
    // The next one is the same file.
    writeFileSync(path.join(dir, 'mark'), '');
    const { bytes } = await ask('xs');
    expect(bytes.equals(readFileSync(path.join(dir, SMALLEST_COVER)))).toBe(true);
  });

  it('is of the new cover once there is one, even if the old small one is still there', async () => {
    const old = (await ask('xs')).bytes;
    await setCover('blue');
    expect(inFolder()).not.toContain(SMALLEST_COVER);
    writeFileSync(path.join(dir, SMALLEST_COVER), old);
    utimesSync(path.join(dir, SMALLEST_COVER), new Date(1e12), new Date(1e12));
    const now = (await ask('xs')).bytes;
    expect(now.equals(old)).toBe(false);
  });

  it('is only for whoever sees the book', async () => {
    expect((await ask('xs')).status).toBe(200);
    expect((await ask('xs', other)).status).toBe(404);
    await asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared: true });
    expect((await ask('xs', other)).status).toBe(200);
    await asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared: false });
    expect((await ask('xs', other)).status).toBe(404);
  });

  it('is the ordinary small one when it can’t be made', async () => {
    // (Not an image, as in the made-up library.)
    const a = await ask('xs', owner, library.other);
    expect(a.status).toBe(200);
    expect(a.type).toBe('image/jpeg');
    expect(a.bytes.toString()).toContain('cover');
    expect(readdirSync(await folderOf(library.other)).filter((f) => f.endsWith('.part'))).toEqual(
      [],
    );
    // Any other size is the large one, as before.
    expect((await ask('xxl')).bytes.equals(readFileSync(path.join(dir, 'cover.jpg')))).toBe(true);
  });

  it('goes with the book: to its new folder, and away when it’s deleted', async () => {
    await ask('xs');
    await asOwner('PATCH', `/books/${library.book}`, { title: 'Another name' });
    await settle();
    const now = await folderOf(library.book);
    expect(now).not.toBe(dir);
    expect(existsSync(path.join(now, SMALLEST_COVER))).toBe(true);
    await asOwner('DELETE', `/books/${library.book}`);
    await asOwner('DELETE', `/trash/${library.book}`);
    await settle();
    expect(existsSync(now)).toBe(false);
    expect(existsSync(dir)).toBe(false);
  });

  it('doesn’t keep the folder of a book that was moved into another', async () => {
    await ask('xs');
    await asOwner('POST', `/books/${library.other}/merge`, { bookIds: [library.book], as: 'full' });
    await settle();
    expect(existsSync(dir)).toBe(false);
  });
});
