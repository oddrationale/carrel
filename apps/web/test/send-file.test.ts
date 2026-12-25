import { afterEach, describe, expect, test, vi } from 'vite-plus/test';
import { API_LEVEL_HEADER } from '@carrel/client';
import { overHttp } from '../src/lib/send-file';

describe('a request over HTTP', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** What a request comes to when it's answered with this. */
  function putAnswered(status: number, text: string, carrels: boolean) {
    vi.stubGlobal(
      'XMLHttpRequest',
      class {
        upload = {};
        status = status;
        responseText = text;
        onloadend = () => {};
        open() {}
        setRequestHeader() {}
        getResponseHeader = (name: string) => (carrels && name === API_LEVEL_HEADER ? '1' : null);
        send() {
          this.onloadend();
        }
      },
    );
    const signal = new AbortController().signal;
    return overHttp.put({ id: 'u', at: 0 }, new Blob(['x']), () => {}, signal);
  }
  const refusal = (code: string) => JSON.stringify({ error: { code, message: 'No.' } });

  test('takes what the server says', async () => {
    await expect(putAnswered(200, '{"id":"u"}', true)).resolves.toEqual({ id: 'u' });
    for (const [status, code] of [
      [401, 'unauthorized'],
      [404, 'not_found'],
      [413, 'too_large'],
    ] as const)
      await expect(putAnswered(status, refusal(code), true)).rejects.toMatchObject({
        status,
        code,
      });
  });

  test('takes nothing from what is in between, but for how much it lets through', async () => {
    for (const status of [200, 401, 403, 404, 502, 503])
      for (const text of ['<html>', '{"id":"u"}', refusal('not_found')])
        await expect(putAnswered(status, text, false)).rejects.toMatchObject({
          status: 0,
          code: 'network_error',
        });
    await expect(putAnswered(413, '<html>', false)).rejects.toMatchObject({ code: 'http_413' });
  });
});
