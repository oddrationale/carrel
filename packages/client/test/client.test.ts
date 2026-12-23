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
    expect(api.coverUrl('b1')).toBe('http://carrel.test/api/v1/books/b1/cover?t=abc');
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
});
