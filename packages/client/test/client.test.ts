/** How the client asks: address, headers and errors. */
import { describe, expect, it } from 'vite-plus/test';
import { ApiError, createClient } from '../src/index.js';

function server(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = async (url: unknown, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status });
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
});
