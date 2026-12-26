import { ApiError, type CarrelClient, type StudyCards } from '@carrel/client';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { openPhone, type Phone } from '../../mobile/src/offline/phone';
import { folderDisk, type FolderDisk } from './folder-disk';
import { noBookmarksOrCards, offline } from './phone-server';

// Flashcards on Android: the server's last answer with all of them, kept on the phone. (What the app says from it is
// held against the server in apps/server/test/phone-study.test.ts.)

vi.mock('@/session/SessionProvider', () => ({ useSession: () => ({ phone, client: online }) }));
vi.mock('@/session/appVersion', () => ({}));
vi.mock('@/lib/query-key', () => ({ queryKeyOf: () => 'me' }));
vi.mock('@/offline/hooks', () => ({}));

let disk: FolderDisk;
let phone: Phone;
/** What the server has, by question. */
let questions: string[];
let asked: (string | undefined)[];
let trouble: null | (() => unknown);
/** Called while the server answers. */
let meanwhile: (() => void) | null;

const cards = (): StudyCards => ({
  zone: 'UTC',
  dayStart: '2026-12-26T00:00:00.000Z',
  newCardsPerDay: 20,
  today: [],
  decks: [{ id: 'deck', bookId: 'moby', bookTitle: 'Moby Dick' }],
  cards: questions.map((question) => ({
    id: question,
    deckId: 'deck',
    bookId: 'moby',
    question,
    answer: 'A whale',
    state: 'new',
    due: '2026-12-01T00:00:00.000Z',
    suspended: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    memory: {
      stability: 0,
      difficulty: 0,
      scheduledDays: 0,
      learningSteps: 0,
      reps: 0,
      lapses: 0,
    },
  })),
});
const client = {
  ...noBookmarksOrCards,
  libraryCatalog: () => Promise.reject(offline()),
  async studyCards(tag?: string) {
    asked.push(tag);
    if (trouble) throw trouble();
    const now = questions.join();
    meanwhile?.();
    return now === tag ? null : { tag: now, body: cards() };
  },
} as unknown as CarrelClient;
/** The server itself, when the phone has nothing to say. */
const online = {
  studySummary: () => Promise.reject(new Error('asked the server')),
  decks: () => Promise.reject(new Error('asked the server')),
  deck: () => Promise.reject(new Error('asked the server')),
  reviewNext: () => Promise.reject(new Error('asked the server')),
  review: () => Promise.reject(new Error('asked the server')),
  undoReview: () => Promise.reject(new Error('asked the server')),
};

function start(userId = 'ishmael') {
  phone = openPhone({ disk, userId });
}
const connect = (using = client) =>
  phone.connect({ client: using, url: 'http://carrel.test', remote: {} as never });
const sync = () => phone.study.sync();
/** The questions in the deck, or what went wrong. */
const here = () =>
  phone.study
    .over(online)
    .deck('deck')
    .then(
      (d) => d.cards.map((c) => c.question),
      (e: Error) => e.message,
    );

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-26T10:00:00Z') });
  disk = folderDisk();
  questions = ['Who?'];
  asked = [];
  trouble = null;
  meanwhile = null;
  start();
});
afterEach(() => {
  phone.close();
  vi.useRealTimers();
  disk.end();
});

it('asks the server until it has the cards, and then has them without a connection', async () => {
  expect(await here()).toBe('asked the server');
  connect();
  await sync();
  phone.close();
  start();
  expect(await here()).toEqual(['Who?']);
  const { decks, studySummary } = phone.study.over(online);
  expect((await decks()).items).toMatchObject([{ bookTitle: 'Moby Dick', due: 1 }]);
  expect(await studySummary()).toMatchObject({ due: 1, fromBooks: ['Moby Dick'] });
});

it('gets them when the library is asked for', async () => {
  connect({
    ...client,
    libraryCatalog: async () => ({ tag: 'a', catalog: { books: [], shelves: [] } }) as never,
  } as CarrelClient);
  await vi.waitFor(async () => expect(await here()).toEqual(['Who?']));
});

it('is only replaced when something changed, and says so then', async () => {
  const told = vi.fn();
  connect();
  await sync();
  phone.study.subscribe(told);
  await sync();
  expect([asked, told.mock.calls.length]).toEqual([[undefined, 'Who?'], 0]);
  questions = ['Who?', 'Where?'];
  await sync();
  expect(told).toHaveBeenCalledOnce();
  expect(await here()).toEqual(['Who?', 'Where?']);
  questions = [];
  await sync();
  expect(await here()).toEqual([]);
});

it('tries again by itself, and keeps what it has until then', async () => {
  connect();
  await sync();
  questions = ['Where?'];
  trouble = offline;
  await sync();
  expect(await here()).toEqual(['Who?']);
  trouble = null;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await here()).toEqual(['Where?']);
});

it('lets the server say it again when that went back to an older version', async () => {
  connect();
  await sync();
  trouble = () => new ApiError(404, 'server_too_old', 'Update your Carrel server to use this.');
  asked = [];
  await sync();
  expect(await here()).toBe('asked the server');
  // (It isn't asked again and again.)
  await vi.advanceTimersByTimeAsync(120_000);
  expect(asked).toHaveLength(1);
  phone.close();
  start();
  expect(await here()).toBe('asked the server');
});

it('takes no answer for someone who has left', async () => {
  connect();
  meanwhile = () => phone.close();
  await sync();
  start();
  expect(await here()).toBe('asked the server');
});

it('is one person’s, and goes when they sign out', async () => {
  connect();
  await sync();
  phone.close();
  start('ahab');
  expect(await here()).toBe('asked the server');
  phone.close();
  start();
  expect(await here()).toEqual(['Who?']);
  expect(phone.signOut()).toBe(true);
  expect(disk.list('own')).toEqual([]);
  start();
  expect(await here()).toBe('asked the server');
});

it('shows what is new on a full phone too, without getting all of it every time', async () => {
  connect();
  await sync();
  questions = ['Where?'];
  asked = [];
  disk.full = true;
  await sync();
  await vi.advanceTimersByTimeAsync(90_000);
  expect(await here()).toEqual(['Where?']);
  expect(new Set(asked.slice(1))).toEqual(new Set(['Where?']));
  disk.heal();
  phone.close();
  start();
  expect(await here()).toEqual(['Who?']);
  connect();
  await sync();
  expect(await here()).toEqual(['Where?']);
});

it('is fetched again when the copy can’t be read, or its database is broken', async () => {
  connect();
  await sync();
  phone.close();
  const db = disk.openDb('own/ishmael.db');
  db.run("update cards set body = '{'");
  db.close();
  start();
  expect(await here()).toBe('asked the server');
  connect();
  await sync();
  expect(await here()).toEqual(['Who?']);
  phone.close();
  disk.put('own/ishmael.db', 'This is no database.'.repeat(100));
  start();
  expect(await here()).toBe('asked the server');
  connect();
  await sync();
  expect(await here()).toEqual(['Who?']);
});

it('keeps the bookmarks of an app from before there were cards here', async () => {
  phone.close();
  const old = disk.openDb('own/ishmael.db');
  old.run('create table bookmarks (id text primary key, body text not null, waits text)');
  old.run('insert into bookmarks values (?, ?, ?)', 'a', '{"id":"a","fraction":0}', 'save');
  old.run('pragma user_version = 1');
  old.close();
  start();
  connect();
  await sync();
  expect([phone.bookmarks.unsent, await here()]).toEqual([1, ['Who?']]);
});

it.each([
  ['useDeck', ['deck', 'deck']],
  ['useDecks', ['decks']],
  ['useStudySummary', ['study-summary']],
])('asks the server when a screen asks again: %s', async (hook, what) => {
  // (Not by its name: the type check here doesn't know the paths that it imports.)
  const queries = new URL('../../mobile/src/api/queries.ts', import.meta.url).href;
  const use = (await import(queries))[hook] as (id: string) => { refetch: () => Promise<unknown> };
  connect();
  await sync();
  const qc = new QueryClient();
  let again!: () => Promise<unknown>;
  const Screen = () => {
    again = use('deck').refetch;
    return null;
  };
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Screen)));
  const queryKey = ['me', ...what];
  const shown = new QueryObserver(qc, qc.getQueryCache().find({ queryKey })!.options as never);
  const stop = shown.subscribe(() => {});
  await vi.waitFor(() => expect(shown.getCurrentResult().isSuccess).toBe(true));
  const before = JSON.stringify(shown.getCurrentResult().data);
  // On another device, while nothing told this one.
  questions = ['Who?', 'Where?'];
  await again();
  expect(asked).toEqual([undefined, 'Who?']);
  expect(JSON.stringify(shown.getCurrentResult().data)).not.toBe(before);
  stop();
  qc.clear();
});
