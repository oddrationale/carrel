import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Highlight, HighlightList, type PutHighlightRequest } from '@carrel/shared';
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
import { fillOldLibrary, OLD } from './old-library.js';

beforeAll(() => startWorld('highlights'));
beforeEach(reset);
afterAll(stopWorld);

const createdAt = '2025-01-01T00:00:00.000Z';
const older = '2025-01-02T00:00:00.000Z';
const later = '2025-01-03T00:00:00.000Z';
const locator = { cfi: 'epubcfi(/6/2[id^,one]!/4/2,/1:0,/1:12)' };
const body = (userId = owner.id): PutHighlightRequest => ({
  userId,
  editionId: library.ebook,
  locator,
  fraction: 0.4,
  label: 'Chapter four',
  text: 'The road was long.',
  before: 'They said',
  after: 'They went.',
  color: 'yellow',
  note: 'First note',
  createdAt,
  changedAt: createdAt,
  changeId: randomUUID(),
  baseVersion: null,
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

const put = (id: string, data: unknown, bearer = owner.session) =>
  request('PUT', `/highlights/${id}`, bearer, data);
const del = (id: string, userId = owner.id, bearer = owner.session) =>
  request('DELETE', `/highlights/${id}?userId=${userId}`, bearer);
const get = (bearer = owner.session, tag?: string) =>
  request('GET', '/highlights', bearer, undefined, tag);
const items = async (bearer?: string) =>
  HighlightList.parse(await (await get(bearer)).json()).items;
const share = (shared: boolean) =>
  asOwner('PUT', '/books/sharing', { bookIds: [library.book], shared });

async function saved(id: string, data: PutHighlightRequest, bearer?: string) {
  const res = await put(id, data, bearer);
  expect(res.status, await res.clone().text()).toBe(200);
  return Highlight.parse(await res.json());
}

async function error(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject({ error: { code } });
}

it('saves a range once and keeps the two kinds of mark apart', async () => {
  const id = randomUUID();
  const bookmarkId = randomUUID();
  const data = body();
  const [first, second] = await Promise.all([saved(id, data), saved(id, data)]);
  const { userId, changeId: _, baseVersion: _base, ...highlight } = data;
  expect(first).toEqual({ ...highlight, id, version: 1 });
  expect(second).toEqual(first);
  const bookmark = { ...data, locator: { editionId: data.editionId }, name: null };
  const putBookmark = (id: string) => request('PUT', `/bookmarks/${id}`, owner.session, bookmark);
  expect((await putBookmark(bookmarkId)).status).toBe(200);
  await error(await putBookmark(id), 404, 'not_found');
  await error(await put(bookmarkId, data), 404, 'not_found');
  expect((await del(bookmarkId)).status).toBe(204);
  expect((await request('DELETE', `/bookmarks/${id}?userId=${userId}`, owner.session)).status).toBe(
    204,
  );
  const bookmarks = await request('GET', '/bookmarks', owner.session);
  expect(await bookmarks.json()).toMatchObject({ items: [{ id: bookmarkId }] });
  expect(await items()).toEqual([first]);
});

it('removes NULs before saving and joining notes, including on retry', async () => {
  const id = randomUUID();
  const data = { ...body(), text: 'a\0b', before: 'c\0d', after: 'e\0f', note: 'g\0h' };
  const first = await saved(id, data);
  expect(first).toMatchObject({ text: 'ab', before: 'cd', after: 'ef', note: 'gh' });
  expect(await saved(id, data)).toEqual(first);

  const edit = { ...data, baseVersion: first.version, changeId: randomUUID(), note: 'i\0j' };
  await saved(id, edit);
  const concurrent = { ...edit, changeId: randomUUID(), note: 'k\0l' };
  const joined = await saved(id, concurrent);
  expect(joined.note).toBe('ij\n\n---\n\nkl');
  expect(await saved(id, concurrent)).toEqual(joined);
});

it('accepts PDF areas at the page edge and rejects a place of the wrong format', async () => {
  const id = randomUUID();
  const data = {
    ...body(),
    locator: { page: 2, areas: [{ x: 0.1 + 0.2 + 0.3, y: 0, width: 0.4, height: 1 }] },
  };
  await error(await put(id, data), 400, 'bad_request');
  await ctx.sql`update editions set format = 'pdf' where id = ${library.ebook}`;
  expect((await saved(id, data)).locator).toEqual(data.locator);
  await error(await put(randomUUID(), body()), 400, 'bad_request');
});

it('bounds the quote, context, range and PDF areas', async () => {
  const data = body();
  const area = { x: 0, y: 0, width: 1, height: 1 };
  for (const fields of [
    { text: 'a'.repeat(5001) },
    { before: 'a'.repeat(101) },
    { after: 'a'.repeat(101) },
    { color: 'green' },
    { locator: { cfi: 'epubcfi(/6/2!/4/2)' } },
    { locator: { cfi: `epubcfi(/6/2[${'a'.repeat(10_000)}]!/4/2,/1:0,/1:1)` } },
    { locator: { ...locator, page: 1, areas: [area] } },
    { locator: { page: 0, areas: [area] } },
    { locator: { page: 1, areas: [] } },
    { locator: { page: 1, areas: Array.from({ length: 501 }, () => area) } },
    { locator: { page: 1, areas: [{ ...area, x: 0.1 }] } },
    { locator: { page: 1, areas: [{ ...area, width: 0 }] } },
  ]) {
    await error(await put(randomUUID(), { ...data, ...fields }), 400, 'invalid_request');
  }
  expect(await items()).toEqual([]);
});

it('joins concurrent notes once and keeps the later colour even if it arrives first', async () => {
  const id = randomUUID();
  const data = body();
  const first = await saved(id, data);
  const a = {
    ...data,
    baseVersion: first.version,
    changeId: randomUUID(),
    changedAt: later,
    color: 'pink' as const,
    note: 'Note from A',
  };
  const b = {
    ...a,
    changeId: randomUUID(),
    changedAt: older,
    color: 'orange' as const,
    note: 'Note from B',
  };
  const fromA = await saved(id, a);
  const fromBoth = await saved(id, b);
  expect(fromBoth).toMatchObject({
    version: fromA.version + 1,
    changedAt: later,
    color: 'pink',
    note: 'Note from A\n\n---\n\nNote from B',
  });
  expect(await saved(id, a)).toEqual(fromBoth);
  expect(await saved(id, b)).toEqual(fromBoth);
  expect(await saved(id, data)).toEqual(fromBoth);

  const resolution = await saved(id, {
    ...data,
    changeId: randomUUID(),
    baseVersion: fromBoth.version,
    color: undefined,
    note: null,
  });
  expect(resolution).toMatchObject({ color: 'pink', note: null });
  expect(await saved(id, b)).toEqual(resolution);
});

it('combines edits to different fields and preserves the original place and quote', async () => {
  const id = randomUUID();
  const data = body();
  const first = await saved(id, data);
  const edit = { ...data, baseVersion: first.version };
  await saved(id, {
    ...edit,
    changeId: randomUUID(),
    changedAt: later,
    color: 'blue',
    note: undefined,
  });
  const fromBoth = await saved(id, {
    ...edit,
    changeId: randomUUID(),
    changedAt: older,
    color: undefined,
    note: 'Edited note',
    locator: { cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:12)' },
    editionId: library.audiobook,
    text: 'Another quote',
  });
  expect(fromBoth).toMatchObject({
    locator,
    editionId: data.editionId,
    text: data.text,
    color: 'blue',
    note: 'Edited note',
  });
});

it('keeps highlights private and allows deletion while the shared book is hidden', async () => {
  const id = randomUUID();
  const data = body(other.id);
  await error(await put(id, data, other.session), 404, 'not_found');
  await share(true);
  const mark = await saved(id, data, other.session);
  expect(await items()).toEqual([]);
  expect(await items(other.session)).toEqual([mark]);
  expect((await del(id)).status).toBe(204);
  await error(await del(id, other.id), 409, 'other_person');
  await error(await put(id, data), 409, 'other_person');
  await share(false);
  expect(await items(other.session)).toEqual([]);
  const edit = { ...data, changeId: randomUUID(), baseVersion: mark.version, note: 'Late edit' };
  await error(await put(id, edit, other.session), 404, 'not_found');
  expect((await del(id, other.id, other.session)).status).toBe(204);
  expect((await del(id, other.id, other.session)).status).toBe(204);
  await error(await put(id, edit, other.session), 410, 'deleted');
  const [marker] = await ctx.sql`select * from marks where id = ${id}`;
  expect(marker).toMatchObject({
    locator: {},
    label: '',
    text: null,
    before: null,
    after: null,
    color: null,
    note: null,
    highlight_sync: null,
  });
  await share(true);
  expect(await items(other.session)).toEqual([]);
});

it('accepts the owner’s pending edit in the trash and refreshes the private ETag on restore', async () => {
  const id = randomUUID();
  const data = body();
  const first = await saved(id, data);
  const response = await get();
  const tag = response.headers.get('etag')!;
  expect(response.headers.get('cache-control')).toBe('private, no-cache');
  expect((await get(owner.session, tag)).status).toBe(304);
  await asOwner('DELETE', `/books/${library.book}`);
  expect((await get(owner.session, tag)).status).toBe(200);
  expect(await items()).toEqual([]);
  const edited = await saved(id, {
    ...data,
    changeId: randomUUID(),
    baseVersion: first.version,
    changedAt: later,
    note: 'Pending edit',
  });
  await asOwner('POST', `/trash/${library.book}/restore`);
  expect((await get(owner.session, tag)).status).toBe(200);
  expect(await items()).toEqual([edited]);
});

it('publishes changes only to that reader and only once per change', async () => {
  await resetWithThree();
  await share(true);
  const id = randomUUID();
  const data = body(other.id);
  const heard = await hearing('owner', async (during) => {
    await during(async () => {
      const first = await saved(id, data, other.session);
      const edit = {
        ...data,
        changeId: randomUUID(),
        baseVersion: first.version,
        note: 'Changed',
        changedAt: later,
      };
      await saved(id, edit, other.session);
      await saved(id, data, other.session);
      await saved(id, edit, other.session);
      await del(id, other.id, other.session);
      await del(id, other.id, other.session);
    });
  });
  const event = { type: 'library', data: { reason: 'highlights' } };
  expect(heard.other).toEqual([event, event, event]);
  expect(heard.owner).toEqual([]);
  expect(heard.third).toEqual([]);
});

it('lets agents read only their own highlights, with the reading place', async () => {
  const id = randomUUID();
  const data = body();
  const mark = await saved(id, data);
  await share(true);
  expect(await items(owner.readToken)).toEqual([mark]);
  const read = await connectAs(owner.readToken);
  const answer = await use(read, 'run_read_operation', { operation: 'listHighlights' });
  expect(answer.isError).toBe(false);
  expect(answer.text).toContain(data.text);
  expect(answer.text).toContain(data.note);
  expect(answer.text).toContain('reading place: 40%');
  const outsider = await connectAs(other.readToken);
  expect((await use(outsider, 'run_read_operation', { operation: 'listHighlights' })).text).toBe(
    'Nothing.',
  );
  await error(await put(id, data, owner.writeToken), 403, 'forbidden');
  await error(await del(id, owner.id, owner.writeToken), 403, 'forbidden');
});

it('adds and removes the highlight columns without changing existing bookmarks', async () => {
  const old = oldServer('highlights_undo');
  try {
    const { sql } = await old.at(13);
    await fillOldLibrary(sql);
    await old.to(25);
    await sql`
      insert into marks (id, user_id, edition_id, locator, fraction, label, name, created_at, changed_at)
      values (${randomUUID()}, ${OLD.first}, ${OLD.ebook}, '{}', 0, 'First page', 'Keep me', now(), now())`;
    const bookmarks = await sql`select * from marks`;
    await old.to(26);
    expect(await sql`select * from marks`).toEqual([
      {
        ...bookmarks[0],
        text: null,
        before: null,
        after: null,
        color: null,
        note: null,
        highlight_sync: null,
      },
    ]);
    await sql`
      insert into marks (id, user_id, edition_id, locator, fraction, label, kind, created_at, changed_at, text)
      values (${randomUUID()}, ${OLD.first}, ${OLD.ebook}, '{}', 0, 'First page', 'highlight', now(), now(), 'Quote')`;
    const undo = readFileSync(new URL('../drizzle/undo/0026.sql', import.meta.url), 'utf8');
    await sql.unsafe(undo);
    expect(await sql`select * from marks`).toEqual(bookmarks);
    await old.to(26);
    expect(await sql`select id from marks`).toEqual(bookmarks.map(({ id }) => ({ id })));
  } finally {
    await old.close();
  }
});
