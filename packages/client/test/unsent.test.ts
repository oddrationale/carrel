/**
 * What waits on a device goes only when Carrel itself says no to it. Not when the app or the server is too old for the
 * other, nor when something else answers.
 */
import { API_LEVEL, API_LEVEL_HEADER, MIN_SERVER_API_LEVEL } from '@carrel/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import {
  createCardAnswers,
  createClient,
  createPlaceKeeper,
  createServerClock,
  type UnsavedPlace,
  type UnsureAnswer,
} from '../src/index.js';

type Says = { status: number; code?: string; level?: number };
const NOT_FINAL: [string, Says][] = [
  ['the app is too old', { status: 426, code: 'app_too_old', level: API_LEVEL + 9 }],
  ['they are signed out', { status: 401, code: 'unauthorized', level: API_LEVEL }],
  ['too much was asked', { status: 429, code: 'rate_limited', level: API_LEVEL }],
  ['something went wrong', { status: 500, code: 'internal', level: API_LEVEL }],
  ...[200, 400, 401, 403, 404, 426].flatMap((status): [string, Says][] => [
    [
      `a server that is too old says ${status}`,
      { status, code: 'not_found', level: MIN_SERVER_API_LEVEL - 1 },
    ],
    [`something else says ${status}`, { status, code: 'not_found' }],
    [`the page of a Wi-Fi says ${status}`, { status }],
  ]),
];

let says: Says | null;
const clock = createServerClock();
/** What it says while nothing is wrong. */
let well: object;
const client = createClient({
  baseUrl: 'http://carrel.test',
  fetch: async () => {
    const { status, code, level } = says ?? { status: 200, level: API_LEVEL };
    const body = !says ? well : code && status !== 200 ? { error: { code, message: 'No.' } } : {};
    return new Response(says && !code ? '<html>Sign in</html>' : JSON.stringify(body), {
      status,
      headers: level === undefined ? {} : { [API_LEVEL_HEADER]: String(level) },
    });
  },
});
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it.each(NOT_FINAL)('a reading place stays when %s', async (_, wrong) => {
  const kept: UnsavedPlace[] = [];
  const saved: number[] = [];
  const places = createPlaceKeeper({
    store: {
      all: () => kept,
      add: (p) => void kept.push(p),
      remove: (p) => void kept.splice(kept.indexOf(p), 1),
    },
    clock,
    put: (id, body) => client.putProgress(id, body),
    onSaved: (p) => void saved.push(p.fraction),
  });
  places.signedIn('jo');
  says = wrong;
  places.keep({ locator: { editionId: 'e1' }, fraction: 0.4, label: '' }, places.moved());
  void places.send('e1');
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(kept.map((p) => p.body.fraction)).toEqual([0.4]);
  // It is sent once that is over.
  says = null;
  well = { editionId: 'e1', locator: {}, fraction: 0.4, label: '', updatedAt: '2026-12-24' };
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect([kept, saved]).toEqual([[], [0.4]]);
  places.signedOut();
});

it.each(NOT_FINAL)('an answer to a card stays when %s', async (_, wrong) => {
  let stored: UnsureAnswer | null = null;
  const open = () =>
    createCardAnswers({
      client,
      clock,
      newId: () => 'id 1',
      userId: 'jo',
      store: { get: () => stored, set: (it) => void (stored = it) },
    });
  says = wrong;
  await expect(open().answer('a', 'good', 900)).rejects.toThrow();
  expect(stored).toMatchObject({ reviewId: 'id 1', cardId: 'a' });
  // The app is opened again, and nothing is different yet.
  await expect(open().next()).rejects.toThrow();
  expect(stored).toMatchObject({ reviewId: 'id 1', cardId: 'a' });
  says = null;
  well = { next: null, remaining: 0 };
  await open().next();
  expect(stored).toBeNull();
});
