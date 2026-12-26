/** What may keep an answer of the API: nothing, unless the endpoint says otherwise itself and is listed here. */
import { afterAll, beforeAll, expect, it } from 'vite-plus/test';
import { app, owner, reset, routes, sampleOf, startWorld, stopWorld } from './access-world.js';

const NOTHING = 'private, no-store';
/** They say it themselves. The ones with `no-cache` have an ETag, or are a stream. */
const OWN: Record<string, string> = {
  'GET /bookmarks': 'private, no-cache',
  'GET /books/:id/cover': 'private, max-age=86400',
  'GET /derived/:id/content': 'private, no-cache',
  'GET /events': 'no-cache',
  'GET /files/:id': 'private, max-age=86400',
  'GET /highlights': 'private, no-cache',
  'GET /library/catalog': 'private, no-cache',
  'GET /oauth/request': 'no-store',
  'GET /reports/:id/screenshot': 'private, no-cache',
  'GET /skills.zip': 'private, no-cache',
  'GET /study/cards': 'private, no-cache',
};

beforeAll(async () => {
  await startWorld('api_cache');
  await reset();
});
afterAll(stopWorld);

const get = (path: string, headers: Record<string, string> = {}, method = 'GET') =>
  app.request(`/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${owner.session}`, ...headers },
  });
const cacheOf = (res: Response) => res.headers.get('cache-control');
const pathOf = (key: string) => sampleOf(routes.find((r) => r.key === key)!).path;

it('is said in every answer, also of an endpoint that forgets it', async () => {
  const own: Record<string, string | null> = {};
  const reads = routes.filter((r) => r.method === 'GET');
  for (const r of reads) {
    const res = await get(sampleOf(r).path);
    await res.body?.cancel();
    if (cacheOf(res) !== NOTHING) own[r.key] = cacheOf(res);
  }
  expect(reads.length).toBeGreaterThan(40);
  expect(own).toEqual(OWN);
});

it('is said without a sign-in, for a mistake, and to an app that is too old', async () => {
  const none = { authorization: '' };
  const answers = [
    await get('/status', none),
    await get('/settings', none),
    await get('/nothing-here'),
    await get('/books/no-id'),
    await get('/settings', { 'carrel-api-level': '1' }),
    await get('/library/views', {}, 'POST'),
  ];
  expect(answers.map((r) => [r.status, cacheOf(r)])).toEqual(
    [200, 401, 404, 400, 426, 404].map((status) => [status, NOTHING]),
  );
});

it.each(['GET /files/:id', 'GET /books/:id/cover'])('lets apps keep %s', async (key) => {
  const path = pathOf(key);
  const whole = await get(path);
  const bytes = Buffer.from(await whole.arrayBuffer());
  const etag = whole.headers.get('etag')!;
  const part = await get(path, { range: 'bytes=2-5' });
  expect([part.status, part.headers.get('content-range')]).toEqual([
    206,
    `bytes 2-5/${bytes.length}`,
  ]);
  expect(Buffer.from(await part.arrayBuffer())).toEqual(bytes.subarray(2, 6));
  const same = await get(path, { 'if-none-match': etag });
  const head = await get(path, {}, 'HEAD');
  const beyond = await get(path, { range: `bytes=${bytes.length}-` });
  expect([same.status, head.status, beyond.status]).toEqual([304, 200, 416]);
  for (const res of [whole, part, same, head, beyond])
    expect([cacheOf(res), res.headers.get('etag')]).toEqual([OWN[key], etag]);
});

it.each(['GET /library/catalog', 'GET /bookmarks', 'GET /highlights', 'GET /study/cards'])(
  'lets apps ask whether their copy is still right: %s',
  async (key) => {
    const etag = (await get(pathOf(key))).headers.get('etag')!;
    const same = await get(pathOf(key), { 'if-none-match': etag });
    expect([same.status, cacheOf(same), same.headers.get('etag')]).toEqual([304, OWN[key], etag]);
  },
);
