/** How the client asks: address, headers and errors. */
import { describe, expect, it } from 'vite-plus/test';
import { API_LEVEL, API_LEVEL_HEADER, ApiError, appIsTooOld, createClient } from '../src/index.js';

function server(status: number, body: unknown, level?: number) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = async (url: unknown, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), {
      status,
      headers: level === undefined ? {} : { [API_LEVEL_HEADER]: String(level) },
    });
  };
  const headers = () => calls.at(-1)?.init.headers as Record<string, string>;
  return { calls, headers, fetch: fetch as typeof globalThis.fetch };
}

describe('createClient', () => {
  it('says the connection was lost, also when that happens half way through the answer', async () => {
    const detail =
      'fetch failed: java.io.IOException: unexpected end of stream on http://carrel.test/';
    const half = new ReadableStream<Uint8Array>({
      start: (to) => to.enqueue(new TextEncoder().encode('{"id":"u1",')),
      pull: (to) => to.error(new TypeError(detail)),
    });
    for (const fetch of [
      () => Promise.reject(new TypeError(detail)),
      () => Promise.resolve(new Response(half)),
    ]) {
      const api = createClient({ baseUrl: 'http://carrel.test/', fetch });
      const e = await api.uploadProgress('u1').catch((x) => x);
      expect(e).toBeInstanceOf(ApiError);
      expect(e).toMatchObject({
        status: 0,
        code: 'network_error',
        message: 'Can’t reach the server. Check your connection and try again.',
      });
    }
  });

  it('sends a piece of a file, and hears from a proxy that it is too large', async () => {
    const { calls, fetch } = server(200, { id: 'u1' }, API_LEVEL);
    const piece = new Uint8Array([1, 2]).buffer;
    const { signal } = new AbortController();
    await createClient({ baseUrl: '', fetch }).uploadPiece('u1', 5, piece, signal);
    expect(calls[0]).toMatchObject({
      url: '/api/v1/uploads/u1?at=5',
      init: { method: 'PUT', body: piece, signal },
    });
    const proxy = createClient({
      baseUrl: '',
      saysLevel: true,
      fetch: async () => new Response('<html>', { status: 413 }),
    });
    await expect(proxy.uploadPiece('u1', 5, piece)).rejects.toMatchObject({
      code: 'http_413',
      message: 'This file is too large for this server.',
    });
  });

  it('takes nothing for an answer that isn’t Carrel’s, once it knows that its server says its level', async () => {
    const error = (code: string) => JSON.stringify({ error: { code, message: 'No.' } });
    // A proxy, the page of a hotel's Wi-Fi, and what looks like Carrel's own.
    const foreign: [number, string][] = [
      [200, '<html>Sign in to this Wi-Fi</html>'],
      [200, '{"ok":true}'],
      [204, ''],
      [404, '404 page not found'],
      [401, error('unauthorized')],
      [404, error('not_found')],
      [426, error('app_too_old')],
      [502, 'Bad Gateway'],
    ];
    for (const [status, body] of foreign) {
      const heard: string[] = [];
      let level: number | undefined = API_LEVEL;
      const opts = {
        baseUrl: '',
        fetch: async () =>
          level === undefined
            ? new Response(body || null, { status, headers: { Date: new Date(0).toUTCString() } })
            : new Response('{}', { headers: { [API_LEVEL_HEADER]: String(level) } }),
        onUnauthorized: () => void heard.push('signed out'),
        onTooOld: () => void heard.push('too old'),
        onServerTime: () => void heard.push('time'),
      };
      const none = { status: 0, code: 'network_error' };
      const what = `${status} ${body}`;
      const api = createClient(opts);
      await api.me();
      level = undefined;
      await expect(api.me(), what).rejects.toMatchObject(none);
      // Also the first one, when that is known already.
      await expect(createClient({ ...opts, saysLevel: true }).me(), what).rejects.toMatchObject(
        none,
      );
      expect(heard, what).toEqual([]);
    }
    // A server from before 0.4.0 never says it.
    const old = createClient({ baseUrl: '', fetch: server(200, { ok: true }).fetch });
    expect(await old.me()).toEqual({ ok: true });
    expect(await old.me()).toEqual({ ok: true });
  });

  it('sends the preview’s mark with a change that was agreed to', async () => {
    const s = server(200, {});
    const api = createClient({ baseUrl: 'http://carrel.test', fetch: s.fetch });
    for (const [method, path, change] of [
      ['PUT', '/derived/d1/sharing', (mark?: string) => api.shareDerived('d1', true, mark)],
      ['DELETE', '/editions/e1', (mark?: string) => api.removeEdition('e1', mark)],
    ] as const) {
      await change('a-mark');
      expect(s.calls.at(-1)!.init.method).toBe(method);
      expect(s.calls.at(-1)!.url).toBe(`http://carrel.test/api/v1${path}`);
      expect(s.headers()['Carrel-Agreed']).toBe('a-mark');
      await change();
      expect(s.headers()).not.toHaveProperty('Carrel-Agreed');
    }
  });

  it('sends the token and the query', async () => {
    const s = server(200, { items: [] });
    const api = createClient({
      baseUrl: 'http://carrel.test/',
      getToken: () => 'abc',
      fetch: s.fetch,
    });
    await api.books({ q: 'emma & co' });
    expect(s.calls[0]!.url).toBe('http://carrel.test/api/v1/books?q=emma%20%26%20co');
    expect(s.headers().Authorization).toBe('Bearer abc');
  });

  it('keeps the sign-in out of addresses', async () => {
    const s = server(200, { url: '/api/v1/files/f1?k=key', expiresAt: '' });
    const opts = { baseUrl: 'http://carrel.test/', getToken: () => 'abc', fetch: s.fetch };
    const api = createClient(opts);
    for (const url of [
      api.fileUrl('f1'),
      api.coverUrl('b1', 'sm'),
      api.eventsUrl(),
      api.mediaUrl('/reader/index.html'),
    ])
      expect(url).not.toContain('abc');
    expect(api.authHeaders()).toEqual({ Authorization: 'Bearer abc' });

    expect(await api.fileLink('f1')).toBe('http://carrel.test/api/v1/files/f1?k=key');
    expect(s.calls[0]).toMatchObject({
      url: 'http://carrel.test/api/v1/files/f1/link',
      init: { method: 'POST' },
    });
    await api.coverLink('b1');
    expect(s.calls[1]!.url).toBe('http://carrel.test/api/v1/books/b1/cover/link');

    const a = server(200, { tracks: [{ url: '/api/v1/files/f2?k=key' }], chapters: [] });
    const { tracks } = await createClient({ ...opts, fetch: a.fetch }).audioLinks('e1');
    expect(a.calls[0]!.url).toBe('http://carrel.test/api/v1/editions/e1/audio/link');
    expect(tracks[0]!.url).toBe('http://carrel.test/api/v1/files/f2?k=key');
  });

  it('opens books on a server that has no links yet', async () => {
    const old = server(404, { error: { code: 'not_found', message: 'No such endpoint.' } }, 1);
    const opts = { baseUrl: 'http://carrel.test', getToken: () => 'a/c', fetch: old.fetch };
    expect(await createClient(opts).fileLink('f1')).toBe(
      'http://carrel.test/api/v1/files/f1?t=a%2Fc',
    );
    const audio = server(200, { tracks: [{ url: '/api/v1/files/f2' }], chapters: [] }, 1);
    const both: typeof fetch = (url, init) =>
      (init?.method === 'POST' ? old : audio).fetch(url, init);
    expect((await createClient({ ...opts, fetch: both }).audioLinks('e1')).tracks[0]!.url).toBe(
      'http://carrel.test/api/v1/files/f2?t=a%2Fc',
    );
    // Not when the file is gone, or the server didn't answer.
    const gone = server(404, { error: { code: 'not_found', message: 'File not found.' } }, 2);
    await expect(createClient({ ...opts, fetch: gone.fetch }).fileLink('f1')).rejects.toThrow();
    await expect(createClient({ ...opts, fetch: gone.fetch }).coverLink('b1')).rejects.toThrow();
  });

  it('throws the server’s code and message, and reports a 401', async () => {
    const seen: ApiError[] = [];
    const s = server(401, { error: { code: 'unauthorized', message: 'Sign in again' } });
    const api = createClient({ baseUrl: '', fetch: s.fetch, onUnauthorized: (e) => seen.push(e) });
    await expect(api.me()).rejects.toMatchObject({ status: 401, code: 'unauthorized' });
    expect(seen).toHaveLength(1);
  });

  it('says its API level, and hears when it is too old', async () => {
    const heard: unknown[] = [];
    const s = server(426, { error: { code: 'app_too_old', message: 'Please update' } }, 9);
    const api = createClient({
      baseUrl: '',
      fetch: s.fetch,
      onTooOld: () => heard.push('too old'),
      onServerLevel: (n) => heard.push(n),
    });
    await expect(api.upload('a.epub', new Uint8Array([1]))).rejects.toMatchObject({
      status: 426,
    });
    expect(s.headers()[API_LEVEL_HEADER]).toBe(String(API_LEVEL));
    expect(heard).toEqual([9, 'too old']);
    expect(appIsTooOld({ minAppApiLevel: API_LEVEL + 1 })).toBe(true);
    expect(appIsTooOld({ minAppApiLevel: API_LEVEL })).toBe(false);
    expect(appIsTooOld({})).toBe(false); // a server from before the check
  });

  it('says the server needs an update only when an older one lacks what was asked', async () => {
    const body = { error: { code: 'not_found', message: 'No such endpoint.' } };
    const ask = (b: unknown, level?: number) =>
      createClient({ baseUrl: '', fetch: server(404, b, level).fetch }).trash();
    await expect(ask(body)).rejects.toMatchObject({ status: 404, code: 'server_too_old' });
    await expect(ask(body, API_LEVEL)).rejects.toMatchObject({ code: 'not_found' });
    const noBook = { error: { code: 'not_found', message: 'Book not found.' } };
    await expect(ask(noBook)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('asks for the letter index outside the book-id route and identifies an older server', async () => {
    const body = { error: { code: 'not_found', message: 'No such endpoint.' } };
    const old = server(404, body, 8);
    const current = server(404, body, API_LEVEL);
    await expect(
      createClient({ baseUrl: '', fetch: old.fetch }).bookLetters({ sort: 'author' }),
    ).rejects.toMatchObject({ status: 404, code: 'server_too_old' });
    expect(old.calls[0]?.url).toBe('/api/v1/library/letters?sort=author');
    await expect(
      createClient({ baseUrl: '', fetch: current.fetch }).bookLetters(),
    ).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('the catalog', () => {
  const catalog = { books: [], shelves: [] };
  /** A server that gives these answers, one after the other. */
  function answering(...answers: (() => Response)[]) {
    const sent: Record<string, string>[] = [];
    const fetch = (async (_url: unknown, init: RequestInit = {}) => {
      sent.push(init.headers as Record<string, string>);
      return answers.shift()!();
    }) as typeof globalThis.fetch;
    return { sent, api: createClient({ baseUrl: 'http://carrel.test', fetch }) };
  }

  it('comes with its tag, and is null when nothing changed since', async () => {
    const { api, sent } = answering(
      () => new Response(JSON.stringify(catalog), { headers: { ETag: 'W/"one"' } }),
      () => new Response(null, { status: 304, headers: { ETag: 'W/"one"' } }),
    );
    expect(await api.libraryCatalog()).toEqual({ tag: 'W/"one"', catalog });
    expect(sent[0]).not.toHaveProperty('If-None-Match');
    expect(await api.libraryCatalog('W/"one"')).toBeNull();
    expect(sent[1]).toMatchObject({ 'If-None-Match': 'W/"one"' });
  });

  it('fails when the answer isn’t whole, or isn’t Carrel’s', async () => {
    for (const body of [
      '',
      '{}',
      '{"books":[]}',
      '{"books":[',
      '<html>Sign in to this Wi-Fi</html>',
      'null',
    ]) {
      const { api } = answering(() => new Response(body));
      await expect(api.libraryCatalog(), body).rejects.toMatchObject({ code: 'bad_answer' });
    }
    // Unchanged, though it wasn't asked.
    const { api } = answering(() => new Response(null, { status: 304 }));
    await expect(api.libraryCatalog()).rejects.toMatchObject({ code: 'bad_answer' });
  });

  it('says that an older server has none', async () => {
    const { api } = answering(
      () =>
        new Response('{"error":{"code":"not_found","message":"No such endpoint."}}', {
          status: 404,
          headers: { [API_LEVEL_HEADER]: '26' },
        }),
    );
    await expect(api.libraryCatalog()).rejects.toMatchObject({ code: 'server_too_old' });
  });
});
