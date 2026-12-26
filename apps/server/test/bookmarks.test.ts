import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Bookmark, BookmarkList, type PutBookmarkRequest } from '@carrel/shared';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vite-plus/test';
import {
  app,
  asOwner,
  connectAs,
  ctx,
  hearing,
  library,
  other,
  owner,
  reset,
  resetWithThree,
  startWorld,
  stopWorld,
  use,
} from './access-world.js';
import { oldServer } from './database.js';
import { sound } from './full-library.js';
import { fillOldLibrary, OLD } from './old-library.js';

beforeAll(() => startWorld('bookmarks'));
beforeEach(reset);
afterAll(stopWorld);

const createdAt = '2025-01-01T12:00:00.000Z';
const renamedAt = '2025-01-02T12:00:00.000Z';
const later = '2025-01-03T12:00:00.000Z';
const body = (userId = owner.id, editionId = library.ebook): PutBookmarkRequest => ({
  userId,
  editionId,
  locator: { editionId, cfi: 'epubcfi(/6/2!/4/2)' },
  fraction: 0.4,
  label: 'Chapter four',
  name: null,
  createdAt,
  changedAt: createdAt,
});

function request(method: string, path: string, bearer: string, json?: unknown, tag?: string) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: {
      authorization: `Bearer ${bearer}`,
      ...(json ? { 'content-type': 'application/json' } : {}),
      ...(tag ? { 'if-none-match': tag } : {}),
    },
    ...(json ? { body: JSON.stringify(json) } : {}),
  });
}

const put = (id: string, data = body(), bearer = owner.session) =>
  request('PUT', `/bookmarks/${id}`, bearer, data);
const del = (id: string, userId = owner.id, bearer = owner.session) =>
  request('DELETE', `/bookmarks/${id}?userId=${userId}`, bearer);
const get = (bearer = owner.session, tag?: string) =>
  request('GET', '/bookmarks', bearer, undefined, tag);
const items = async (bearer?: string) => BookmarkList.parse(await (await get(bearer)).json()).items;
const share = (shared: boolean) =>
  asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared });

async function saved(id: string, data?: PutBookmarkRequest, bearer?: string): Promise<Bookmark> {
  const res = await put(id, data, bearer);
  expect(res.status).toBe(200);
  return Bookmark.parse(await res.json());
}

async function error(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject({ error: { code } });
}

it('accepts the same add twice and only changes the name on a newer write', async () => {
  const id = randomUUID();
  const data = body();
  const [first, second] = await Promise.all([saved(id, data), saved(id, data)]);
  const { userId: _, ...mark } = data;
  expect(first).toEqual({ ...mark, id });
  expect(second).toEqual(first);

  const update = {
    ...data,
    editionId: library.audiobook,
    locator: { editionId: library.audiobook, audioMs: 10000 },
    fraction: 0.1,
    label: 'Another chapter',
    name: 'A new name',
    createdAt: renamedAt,
    changedAt: renamedAt,
  };
  const renamed = { ...first, name: update.name, changedAt: renamedAt };
  expect(await saved(id, update)).toEqual(renamed);
  expect(await saved(id, { ...update, name: 'Same time' })).toEqual(renamed);
  expect(await saved(id, data)).toEqual(renamed);
  expect(await items()).toEqual([renamed]);
});

it('removes NULs from a bookmark name on creation and rename', async () => {
  const id = randomUUID();
  expect((await saved(id, { ...body(), name: 'a\0b' })).name).toBe('ab');
  const edit = { ...body(), changedAt: renamedAt, name: 'c\0d' };
  const renamed = await saved(id, edit);
  expect(renamed.name).toBe('cd');
  expect(await saved(id, edit)).toEqual(renamed);
});

it('caps a fast clock, recognizes its retry and still accepts the next real change', async () => {
  const id = randomUUID();
  const data = { ...body(), name: 'Fast clock', changedAt: '2099-01-01T00:00:00.000Z' };
  const from = Date.now();
  const first = await saved(id, data);
  expect(Date.parse(first.changedAt)).toBeGreaterThanOrEqual(from);
  expect(Date.parse(first.changedAt)).toBeLessThanOrEqual(Date.now());
  expect(await saved(id, data)).toEqual(first);
  const changedAt = new Date().toISOString();
  expect(changedAt > first.changedAt).toBe(true);
  expect(await saved(id, { ...data, changedAt, name: 'Real time' })).toMatchObject({
    changedAt,
    name: 'Real time',
  });
});

it('deletes regardless of time, scrubs the marker and never resurrects it on another PUT', async () => {
  const id = randomUUID();
  await saved(id, { ...body(), name: 'Private', changedAt: renamedAt });
  expect((await del(id)).status).toBe(204);
  const [marker] = await ctx.sql`select * from marks where id = ${id}`;
  expect(marker).toMatchObject({
    locator: {},
    fraction: 0,
    label: '',
    name: null,
    client_changed_at: null,
    deleted_at: expect.any(Date),
  });
  expect((await del(id)).status).toBe(204);
  expect(await ctx.sql`select * from marks where id = ${id}`).toEqual([marker]);
  await error(await put(id, { ...body(), changedAt: later }), 410, 'deleted');
  expect(await items()).toEqual([]);
});

it('acknowledges an unknown id without keeping a marker', async () => {
  const id = randomUUID();
  expect((await del(id)).status).toBe(204);
  expect(await ctx.sql`select * from marks where id = ${id}`).toEqual([]);
});

it('keeps each person’s bookmarks private, including from the server owner', async () => {
  const id = randomUUID();
  await share(true);
  const privateMark = await saved(id, { ...body(other.id), name: 'Mine alone' }, other.session);
  expect(await items()).toEqual([]);
  expect((await del(id)).status).toBe(204);
  expect(await items(other.session)).toEqual([privateMark]);
  const own = await saved(id, { ...body(), name: 'My own copy' });
  expect(await items()).toEqual([own]);
  expect(await items(other.session)).toEqual([privateMark]);
});

it('rejects PUT and DELETE from an old outbox signed in as someone else', async () => {
  const id = randomUUID();
  const first = await saved(id);
  await error(await put(id, { ...body(), changedAt: later }, other.session), 409, 'other_person');
  await error(await del(id, owner.id, other.session), 409, 'other_person');
  await error(await del(randomUUID(), owner.id, other.session), 409, 'other_person');
  expect(await items()).toEqual([first]);
  expect(await items(other.session)).toEqual([]);
});

it('hides bookmarks while unshared, and restores only those that were kept', async () => {
  const id = randomUUID();
  const keepId = randomUUID();
  const data = body(other.id);
  await error(await put(id, data, other.session), 404, 'not_found');
  await share(true);
  await saved(id, data, other.session);
  const kept = await saved(keepId, data, other.session);

  await share(false);
  expect(await items(other.session)).toEqual([]);
  await error(await put(id, { ...data, changedAt: renamedAt }, other.session), 404, 'not_found');
  expect((await del(id, other.id, other.session)).status).toBe(204);
  await error(await put(id, { ...data, changedAt: later }, other.session), 410, 'deleted');

  await share(true);
  expect(await items(other.session)).toEqual([kept]);
});

it('hides bookmarks in the trash, accepts the owner’s pending writes and restores what remains', async () => {
  const keepId = randomUUID();
  const deleteId = randomUUID();
  await saved(keepId);
  await saved(deleteId);
  await asOwner('DELETE', `/books/${library.book}`);
  expect(await items()).toEqual([]);
  const kept = await saved(keepId, { ...body(), name: 'Renamed', changedAt: renamedAt });
  expect((await del(deleteId)).status).toBe(204);
  expect(await items()).toEqual([]);
  await asOwner('POST', `/trash/${library.book}/restore`);
  expect(await items()).toEqual([kept]);
});

it('cascades edition deletion to live bookmarks and deletion markers', async () => {
  const ids = [randomUUID(), randomUUID()];
  const data = body(owner.id, library.extra);
  for (const id of ids) await saved(id, data);
  expect((await del(ids[1]!)).status).toBe(204);

  await asOwner('DELETE', `/editions/${library.extra}`);
  expect(await ctx.sql`select * from marks where edition_id = ${library.extra}`).toEqual([]);
  expect(await items()).toEqual([]);
  await error(await put(ids[0]!, data), 404, 'not_found');
});

it('returns a private ETag, 304 when unchanged and a different tag when visibility changes', async () => {
  const id = randomUUID();
  await share(true);
  const data = body(other.id);
  const mark = await saved(id, data, other.session);
  const response = await get(other.session);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-cache');
  const tag = response.headers.get('etag')!;
  expect(tag).toMatch(/^W\/"[0-9a-f]+"$/);
  expect(await response.json()).toEqual({ items: [mark] });
  expect((await get(owner.session, tag)).status).toBe(200);
  await saved(id, data, other.session);
  const unchanged = await get(other.session, tag);
  expect(unchanged.status).toBe(304);
  expect(unchanged.headers.get('etag')).toBe(tag);
  expect(await unchanged.text()).toBe('');

  await share(false);
  const hidden = await get(other.session, tag);
  expect(hidden.status).toBe(200);
  expect(hidden.headers.get('etag')).not.toBe(tag);
  expect(await hidden.json()).toEqual({ items: [] });
});

it('announces a change only to the person who made it, and only once on retry', async () => {
  await resetWithThree();
  await share(true);
  const id = randomUUID();
  const data = body(other.id);
  const heard = await hearing('owner', async (during) => {
    await during(async () => {
      await saved(id, data, other.session);
      await saved(id, data, other.session);
      expect((await del(id, other.id, other.session)).status).toBe(204);
      expect((await del(id, other.id, other.session)).status).toBe(204);
    });
  });
  const events = [{ type: 'library', data: { reason: 'bookmarks' } }];
  expect(heard.other).toEqual([...events, ...events]);
  expect(heard.owner).toEqual([]);
  expect(heard.third).toEqual([]);
});

it('lets a Read only agent read its person’s bookmarks and refuses writes even with Full access', async () => {
  const id = randomUUID();
  const mark = await saved(id, { ...body(), name: 'Marked for later' });
  expect(await items(owner.readToken)).toEqual([mark]);
  const read = await connectAs(owner.readToken);
  const answer = await use(read, 'run_read_operation', { operation: 'listBookmarks' });
  expect(answer.isError).toBe(false);
  expect(answer.text).toContain('Marked for later');
  const outsider = await connectAs(other.readToken);
  expect((await use(outsider, 'run_read_operation', { operation: 'listBookmarks' })).text).toBe(
    'Nothing.',
  );
  await error(await put(id, { ...body(), changedAt: later }, owner.writeToken), 403, 'forbidden');
  await error(await del(id, owner.id, owner.writeToken), 403, 'forbidden');
});

it('rejects oversized bookmark locators', async () => {
  const id = randomUUID();
  const data = body();
  const oversized = 'a'.repeat(10_001);
  for (const field of ['cfi', 'href', 'editionId']) {
    const locator = { ...data.locator, [field]: oversized };
    await error(await put(id, { ...data, locator }), 400, 'invalid_request');
  }
  expect(await items()).toEqual([]);
});

it('undoes and reapplies migration 0025 without changing the existing library', async () => {
  const old = oldServer('bookmarks_undo');
  try {
    const { sql } = await old.at(13);
    await fillOldLibrary(sql);
    await old.to(25);
    await sql`
      insert into marks (id, user_id, edition_id, locator, fraction, label, created_at, changed_at)
      values (${randomUUID()}, ${OLD.first}, ${OLD.ebook}, '{}', 0, 'First page', now(), now())`;
    const editions = await sql`select * from editions order by id`;
    const migrations = () => sql`select hash from drizzle.__drizzle_migrations order by created_at`;
    const before = await migrations();
    const undo = readFileSync(new URL('../drizzle/undo/0025.sql', import.meta.url), 'utf8');
    await sql.unsafe(undo);
    expect(await sql`select to_regclass('marks') as table`).toEqual([{ table: null }]);
    expect(await migrations()).toEqual(before.slice(0, -1));
    expect(await sql`select * from editions order by id`).toEqual(editions);
    await old.to(25);
    expect(await sql`select * from marks`).toEqual([]);
    expect(await migrations()).toEqual(before);
  } finally {
    await old.close();
  }
});

it('moves bookmarks with chapter audio for every reader and keeps their rename times', async () => {
  await resetWithThree();
  await share(true);
  const edition = library.audiobook;
  const path = `/editions/${edition}`;
  const upload = async (name: string) =>
    (await asOwner('POST', `/uploads?name=${name}.mp3`, sound(ctx.config.workDir, library.mark)))
      .id;
  const chapters = async (): Promise<{ startMs: number; endMs: number }[]> =>
    (await asOwner('GET', `${path}/audio`)).chapters;
  await asOwner('POST', `${path}/segments`, {
    segments: [{ upload: library.audio, at: 0 }, { upload: await upload('last') }],
  });
  const original = await chapters();
  const make = (audioMs: number, userId = owner.id) => ({
    ...body(userId, edition),
    locator: { editionId: edition, audioMs },
    fraction: audioMs / original[2]!.endMs,
  });
  const before = await saved(randomUUID(), make(100));
  const inChapter = await saved(randomUUID(), make(original[1]!.startMs + 100));
  const afterData = make(original[2]!.startMs + 100, other.id);
  const after = await saved(randomUUID(), afterData, other.session);
  const deleted = await saved(randomUUID(), make(original[1]!.startMs + 200));
  expect((await del(deleted.id)).status).toBe(204);
  const marker = () => ctx.sql`select * from marks where id = ${deleted.id}`;
  const deletedBefore = await marker();
  const tag = (await get(other.session)).headers.get('etag')!;
  const replacement = await upload('replacement');
  const seen = await hearing('owner', async (during) => {
    await during(() =>
      asOwner('POST', `${path}/segments`, { segments: [{ upload: replacement, replace: 1 }] }),
    );
  });
  for (const person of ['owner', 'other', 'third'] as const) {
    expect(
      seen[person].filter((e) => e.type === 'library' && e.data.reason === 'bookmarks'),
    ).toEqual(person === 'third' ? [] : [{ type: 'library', data: { reason: 'bookmarks' } }]);
  }
  const replaced = await chapters();
  const moved = (mark: Bookmark, audioMs: number, total: number) => ({
    ...mark,
    locator: { editionId: edition, audioMs },
    fraction: audioMs / total,
  });
  const total = replaced[2]!.endMs;
  expect(await items()).toEqual(
    expect.arrayContaining([
      moved(before, 100, total),
      moved(inChapter, replaced[1]!.startMs, total),
    ]),
  );
  const movedAfter = moved(after, replaced[2]!.startMs + 100, total);
  expect(await items(other.session)).toEqual([movedAfter]);
  expect((await get(other.session, tag)).status).toBe(200);
  expect(await marker()).toEqual(deletedBefore);

  const renamed = await saved(
    after.id,
    { ...afterData, name: 'Later name', changedAt: renamedAt },
    other.session,
  );
  expect(renamed).toEqual({ ...movedAfter, name: 'Later name', changedAt: renamedAt });

  // Clearing old audio leaves the active timeline and its bookmarks where they are.
  await asOwner('DELETE', `${path}/replaced`);
  expect(await items(other.session)).toEqual([renamed]);
  expect(await chapters()).toEqual(replaced);

  await asOwner('POST', `${path}/segments`, {
    segments: [{ upload: await upload('between'), at: 2 }],
  });
  const inserted = await chapters();
  expect(await items(other.session)).toEqual([
    moved(renamed, inserted[3]!.startMs + 100, inserted[3]!.endMs),
  ]);
  expect(await marker()).toEqual(deletedBefore);
});
