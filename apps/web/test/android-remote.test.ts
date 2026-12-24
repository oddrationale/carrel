import { API_LEVEL_HEADER, type CarrelClient } from '@carrel/client';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { queryKeyOf } from '../../mobile/src/lib/query-key';

vi.mock('../../mobile/node_modules/expo-file-system', () => ({
  Directory: class {},
  File: class {},
  Paths: {},
}));
const { remoteOf } = await import('../../mobile/src/offline/remote');

const me = vi.fn(async () => ({}));
const ask = (status: number, headers: Record<string, string>) => {
  vi.stubGlobal('fetch', async () => new Response(null, { status, headers }));
  const client = { me } as unknown as CarrelClient;
  return remoteOf(client, 'https://a', () => ({})).file('f');
};
afterEach(() => void vi.unstubAllGlobals());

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
