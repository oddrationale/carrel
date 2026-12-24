import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { API_LEVEL_HEADER, ApiError } from '@carrel/client';
import { keyOf, overHttp, pace, sendFile, type Sent, type Wire } from '../src/lib/send-file';

const KB = 1024;
const MB = 1024 * KB;
beforeEach(() => Object.assign(pace, { bytes: MB, most: 64 * MB }));

const fileOf = (size: number, name = 'a.m4b', lastModified = 1) =>
  new File([Uint8Array.from({ length: size }, (_, i) => i % 251)], name, { lastModified });
const lost = () => new ApiError(0, 'network_error', '');

/** A server at the end of a connection of so many bytes a second. `trouble` can fail a request, after some bytes. */
function serverWith({
  speed = 125 * KB,
  trouble = (_n: number): { after?: number; error?: ApiError } | undefined => undefined,
} = {}) {
  const uploads = new Map<string, { name: string; key: string; size: number; got: Uint8Array[] }>();
  const got = (id: string) => uploads.get(id)!.got.reduce((n, b) => n + b.length, 0);
  const seen = { pieces: [] as number[], whole: 0, waits: [] as number[], longest: 0 };
  let clock = 0;
  let requests = 0;
  const state = (id: string) => {
    const u = uploads.get(id);
    if (!u) throw new ApiError(404, 'not_found', 'That upload wasn’t found.');
    return {
      id,
      name: u.name,
      sizeBytes: u.size,
      receivedBytes: got(id),
      finished: false,
    };
  };
  const wire: Wire = {
    start: async (f, key) => {
      for (const [id, u] of uploads) if (u.key === key) return state(id);
      const id = `u${uploads.size}`;
      uploads.set(id, { name: f.name, key, size: f.size, got: [] });
      return state(id);
    },
    progress: async (id) => state(id),
    finish: async (id) => {
      expect(got(id)).toBe(uploads.get(id)!.size);
      return { id };
    },
    put: async (to, body, moved) => {
      const t = trouble(requests++);
      const bytes = new Uint8Array(await body.arrayBuffer());
      const arrives = t ? Math.min(t.after ?? 0, bytes.length) : bytes.length;
      moved(arrives);
      const took = (arrives / speed) * 1000 + 50;
      clock += took;
      seen.longest = Math.max(seen.longest, took);
      if ('whole' in to) {
        if (t) throw t.error ?? lost();
        seen.whole++;
        return { id: 'whole' };
      }
      expect(to.at).toBe(got(to.id));
      uploads.get(to.id)!.got.push(bytes.slice(0, arrives));
      if (t) throw t.error ?? lost();
      seen.pieces.push(bytes.length);
      return state(to.id);
    },
    now: () => clock,
    pause: async (ms) => void seen.waits.push(ms),
    online: () => true,
  };
  const content = (id: string) => new Blob(uploads.get(id)!.got as BlobPart[]).arrayBuffer();
  return { wire, uploads, seen, content };
}
const send = (f: File, wire: Wire, said: Sent[] = [], signal = new AbortController().signal) =>
  sendFile(f, (s) => said.push(s), signal, wire);
const same = async (f: File, sent: Promise<ArrayBuffer>) =>
  expect(Buffer.from(await sent).equals(Buffer.from(await f.arrayBuffer()))).toBe(true);

describe('sending a file', () => {
  test('a small one goes in one request', async () => {
    const s = serverWith();
    expect(await send(fileOf(500 * KB), s.wire)).toBe('whole');
    expect(s.seen).toMatchObject({ whole: 1, pieces: [] });
  });

  test('on a slow connection no request takes long, and all of it arrives', async () => {
    const s = serverWith({ speed: 125 * KB });
    const f = fileOf(12 * MB);
    await same(f, s.content(await send(f, s.wire)));
    expect(s.seen.longest).toBeLessThan(15_000);
    expect(s.seen.pieces.length).toBeGreaterThan(8);
  });

  test('on a fast one the pieces get large, and the end of a file doesn’t make them small again', async () => {
    const s = serverWith({ speed: 100 * MB });
    await send(fileOf(30 * MB), s.wire);
    expect(s.seen.pieces.length).toBeLessThan(6);
    expect(pace.bytes).toBeGreaterThan(16 * MB);
    const before = pace.bytes;
    await send(fileOf(10 * KB), s.wire);
    expect(pace.bytes).toBe(before);
    // So the parts of an audiobook take one request each.
    await send(fileOf(5 * MB), s.wire);
    expect(s.seen.whole).toBe(2);
    // It moves 35 MB through memory, which takes a busy CI machine more than the usual 5 seconds.
  }, 30_000);

  test('after a lost connection it goes on from where the server is, and says that it waits', async () => {
    const s = serverWith({ trouble: (n) => (n === 2 ? { after: 300 * KB } : undefined) });
    const f = fileOf(5 * MB);
    const said: Sent[] = [];
    await same(f, s.content(await send(f, s.wire, said)));
    expect(s.seen.waits).toHaveLength(1);
    expect(said.filter((x) => x.waiting)).toHaveLength(1);
    expect(said.at(-1)).toEqual({ bytes: f.size, waiting: false });
  });

  test('a small file that didn’t make it is sent again', async () => {
    const s = serverWith({ trouble: (n) => (n === 0 ? {} : undefined) });
    const f = fileOf(100 * KB);
    expect(await send(f, s.wire)).toBe('whole');
  });

  test('it bears it when nothing answers while the server restarts, but gives up in the end', async () => {
    const back = serverWith({ trouble: (n) => (n < 5 ? {} : undefined) });
    const f = fileOf(2 * MB);
    await same(f, back.content(await send(f, back.wire)));
    const s = serverWith({ trouble: () => ({}) });
    await expect(send(fileOf(2 * MB), s.wire)).rejects.toMatchObject({ status: 0 });
    // Several minutes of patience.
    expect(s.seen.waits.reduce((a, b) => a + b, 0)).toBeGreaterThan(5 * 60_000);
  });

  test('losing it often is no reason to give up while it gets further each time', async () => {
    const s = serverWith({ trouble: (n) => (n % 2 ? { after: 50 * KB } : undefined) });
    const f = fileOf(20 * MB);
    await same(f, s.content(await send(f, s.wire)));
    expect(s.seen.waits.length).toBeGreaterThan(15);
    expect(Math.max(...s.seen.waits)).toBeLessThan(5_000);
  });

  test('what the server refuses isn’t tried again', async () => {
    for (const e of [
      new ApiError(507, 'disk_full', ''),
      new ApiError(413, 'too_large', ''),
      new ApiError(401, 'unauthorized', ''),
    ]) {
      const s = serverWith({ trouble: () => ({ error: e }) });
      await expect(send(fileOf(2 * MB), s.wire)).rejects.toBe(e);
      expect(s.seen.waits).toEqual([]);
    }
  });

  test('a proxy with a limit on the size of a request gets smaller ones', async () => {
    const s = serverWith({ speed: 100 * MB });
    const put = s.wire.put.bind(s.wire);
    s.wire.put = async (to, body, ...rest) => {
      if (body.size > MB) throw new ApiError(413, 'http_413', '');
      return put(to, body, ...rest);
    };
    const f = fileOf(10 * MB);
    await same(f, s.content(await send(f, s.wire)));
  });

  test('one that was cleared on the server starts over', async () => {
    const s = serverWith({ trouble: (n) => (n === 2 ? {} : undefined) });
    const progress = s.wire.progress.bind(s.wire);
    let cleared = false;
    s.wire.progress = async (id) => {
      if (!cleared) s.uploads.delete(id);
      cleared = true;
      return progress(id);
    };
    const f = fileOf(5 * MB);
    await same(f, s.content(await send(f, s.wire)));
    expect(cleared).toBe(true);
  });

  test('chosen again it goes on, unless it’s another file', async () => {
    const f = fileOf(3 * MB);
    const stop = new AbortController();
    const s = serverWith({
      trouble: (n) => {
        if (n === 1) stop.abort();
        return n === 1 ? { after: 10 * KB } : undefined;
      },
    });
    await expect(send(f, s.wire, [], stop.signal)).rejects.toMatchObject({ status: 0 });
    expect(s.seen.waits).toEqual([]);
    expect(await send(fileOf(3 * MB), s.wire)).toBe('u0');
    await same(f, s.content('u0'));
    const keys = [f, fileOf(3 * MB, 'b.m4b'), fileOf(3 * MB, 'a.m4b', 2), fileOf(3 * MB + 1)];
    expect(new Set(await Promise.all(keys.map(keyOf))).size).toBe(4);
    const other = new File([new Uint8Array(3 * MB)], 'a.m4b', { lastModified: 1 });
    expect(await keyOf(other)).not.toBe(await keyOf(f));
  });

  test('a file that is gone from the device isn’t taken for a lost connection', async () => {
    const f = fileOf(2 * MB);
    const s = serverWith({ trouble: () => ({}) });
    const slice = f.slice.bind(f);
    let there = true;
    f.slice = (...a) => {
      const b = slice(...a);
      if (!there) b.arrayBuffer = () => Promise.reject(new Error('NotReadableError'));
      return b;
    };
    const put = s.wire.put.bind(s.wire);
    s.wire.put = (...a) => {
      there = false;
      return put(...a);
    };
    await expect(send(f, s.wire)).rejects.toMatchObject({ code: 'file_gone' });
  });
});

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
