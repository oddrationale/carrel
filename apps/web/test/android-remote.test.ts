import { API_LEVEL_HEADER, type CarrelClient } from '@carrel/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { runDue } from '../../mobile/src/lib/later';
import { queryKeyOf } from '../../mobile/src/lib/query-key';
import { fetchSignedIn } from '../../mobile/src/lib/url';

vi.mock('../../mobile/node_modules/expo-sqlite', () => ({}));
vi.mock('../../mobile/node_modules/expo-file-system', () => ({
  Directory: class {},
  File: class {
    parentDirectory = { create: () => {} };
  },
  Paths: {},
  // One whose connection has died, without anyone saying so.
  DownloadTask: class {
    constructor(_url: string, _to: unknown, { onProgress }: { onProgress: () => void }) {
      arrives = onProgress;
    }
    downloadAsync = () => new Promise(() => {});
  },
}));
let arrives: () => void;
const { remoteOf } = await import('../../mobile/src/offline/remote');

const me = vi.fn(async () => ({}));
const ask = (status: number, headers: Record<string, string>) => {
  vi.stubGlobal('fetch', async () => new Response(null, { status, headers }));
  const client = { me } as unknown as CarrelClient;
  return remoteOf(client, 'https://a', () => ({})).file('f');
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('asking about a file', () => {
  const file = { ETag: '"abc"', 'Content-Length': '16', 'Content-Type': 'application/epub+zip' };
  const carrel = { [API_LEVEL_HEADER]: '15' };

  it('believes Carrel', async () => {
    expect(await ask(200, { ...file, ...carrel })).toEqual({ tag: 'abc', size: 16 });
    await expect(ask(404, carrel)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('leaves it to whoever asked what an ended sign-in means', async () => {
    await expect(ask(401, carrel)).rejects.toMatchObject({ status: 401 });
    expect(me).not.toHaveBeenCalled();
  });

  it.each([
    ['the page of a hotel', { ...file, 'Content-Type': 'text/html' }],
    ['a file from someone else', file],
    ['a page, even with Carrel’s header', { ...file, ...carrel, 'Content-Type': 'text/html' }],
  ])('doesn’t believe %s', async (_, headers) => {
    await expect(ask(200, headers)).rejects.toThrow('isn’t Carrel’s answer');
  });
});

it('gives up on a connection that went silent, also where timers stand still', async () => {
  const at = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(at);
  vi.stubGlobal('setTimeout', () => 0);
  const ended = vi.fn();
  remoteOf({ me } as unknown as CarrelClient, 'https://a', () => ({}))
    .download({
      id: 'f',
      to: 'f.part',
      from: 0,
      tag: 'abc',
      onProgress: () => {},
      signal: new AbortController().signal,
    })
    .catch(ended);
  const pass = async (seconds: number) => {
    clock.mockReturnValue(at + seconds * 1000);
    runDue();
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  await pass(19);
  arrives();
  await pass(38);
  expect(ended).not.toHaveBeenCalled();
  await pass(40);
  expect(ended).toHaveBeenCalledOnce();
});

it('gives a screenshot two minutes to go, and the rest seconds', async () => {
  const at = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(at);
  vi.stubGlobal('setTimeout', () => 0);
  // A connection on which nothing comes back.
  vi.stubGlobal(
    'fetch',
    (_: string, { signal }: RequestInit) =>
      new Promise((_resolve, reject) => signal!.addEventListener('abort', reject)),
  );
  const ended: string[] = [];
  for (const path of ['/uploads?name=screenshot', '/reports'])
    fetchSignedIn(`https://a/api/v1${path}`, { method: 'POST' }).catch(() => ended.push(path));
  const pass = async (seconds: number) => {
    clock.mockReturnValue(at + seconds * 1000);
    runDue();
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  await pass(15);
  expect(ended).toEqual(['/reports']);
  await pass(119);
  expect(ended).toHaveLength(1);
  await pass(120);
  expect(ended).toHaveLength(2);
});

it('keeps what was loaded for one person apart from another’s', () => {
  const session = (id: string, ended?: boolean) => ({
    serverUrl: 'https://a',
    user: { id },
    ended,
  });
  const keys = [session('ishmael'), session('ahab'), session('ishmael', true)].map(queryKeyOf);
  expect(new Set(keys).size).toBe(3);
  expect(queryKeyOf(null)).toBe(queryKeyOf(session('ahab', true)));
});
