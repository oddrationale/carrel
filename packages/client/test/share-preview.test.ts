import type { PreviewRequest } from '@carrel/shared';
import { expect, test } from 'vite-plus/test';
import {
  ApiError,
  askWhatOthersWillSee,
  askWhoWillSee,
  booksAnswer,
  canShareOne,
  changedSince,
  changeWhoSees,
  createClient,
  isGone,
  isLastShared,
  nobodyElseSees,
  shareAsShown,
  showingOne,
  wasRefused,
  type OneShared,
} from '../src/index.js';

const book = { title: 'Emma', authors: ['Jane Austen'] };
const file: OneShared = { type: 'file', id: 'e1' };
const item: OneShared = { type: 'item', id: 'd1' };

type Sent = { method: string; path: string; body: unknown; mark: string | null };
/** A client of a server that says `answer`, and what it was sent. */
function against(answer: (sent: Sent) => [status: number, body: unknown], level = 28) {
  const sent: Sent[] = [];
  const client = createClient({
    baseUrl: 'http://here',
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      const one: Sent = {
        method: init?.method ?? 'GET',
        path: new URL(new Request(url).url).pathname,
        body: init?.body ? JSON.parse(init.body as string) : undefined,
        mark: headers.get('carrel-agreed'),
      };
      sent.push(one);
      const [status, body] = answer(one);
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', 'carrel-api-level': String(level) },
      });
    },
  });
  return { client, sent };
}

const showsFile = (seenBy: 'everyone' | 'you', already = false) => ({
  ask: true,
  mark: 'm1',
  effects: {
    operation: 'setEditionHidden' as const,
    book,
    edition: { id: 'e1', title: 'Emma' },
    hidden: false,
    yours: true,
    already,
    seenBy,
  },
});

test('what is asked is the change that lets others see it', () => {
  const all: [OneShared, 'share' | 'show', PreviewRequest][] = [
    [file, 'share', { operation: 'setEditionSharing', input: { id: 'e1', shared: true } }],
    [file, 'show', { operation: 'setEditionHidden', input: { id: 'e1', hidden: false } }],
    [item, 'share', { operation: 'setDerivedSharing', input: { id: 'd1', shared: true } }],
    [item, 'show', { operation: 'setDerivedHidden', input: { id: 'd1', hidden: false } }],
  ];
  for (const [one, what, asked] of all) expect(showingOne(one, what)).toEqual(asked);
});

test('what is done is that change, with the mark of the answer that was agreed to', async () => {
  // (As the server says it: what isn't so isn't there.)
  const { client, sent } = against(({ path, body }) => {
    const it = { id: path.split('/').at(-2) };
    return [200, Object.values(body as object)[0] ? { ...it, ...(body as object) } : it];
  });
  await changeWhoSees(client, file, 'share', 'm1');
  await changeWhoSees(client, file, 'show', 'm2');
  await changeWhoSees(client, item, 'share', 'm3');
  await changeWhoSees(client, item, 'show', 'm4');
  await changeWhoSees(client, file, 'keep');
  await changeWhoSees(client, file, 'hide');
  await changeWhoSees(client, item, 'keep');
  await changeWhoSees(client, item, 'hide');
  expect(sent.map((s) => [s.path.replace('/api/v1', ''), s.body, s.mark])).toEqual([
    ['/editions/e1/sharing', { shared: true }, 'm1'],
    ['/editions/e1/hiding', { hidden: false }, 'm2'],
    ['/derived/d1/sharing', { shared: true }, 'm3'],
    ['/derived/d1/hiding', { hidden: false }, 'm4'],
    ['/editions/e1/sharing', { shared: false }, null],
    ['/editions/e1/hiding', { hidden: true }, null],
    ['/derived/d1/sharing', { shared: false }, null],
    ['/derived/d1/hiding', { hidden: true }, null],
  ]);
});

test('there is nothing to ask only when the server says that nobody else gets to see it', () => {
  type Answer = Parameters<typeof nobodyElseSees>[0];
  expect(nobodyElseSees(showsFile('you') as Answer)).toBe(true);
  expect(nobodyElseSees(showsFile('everyone', true) as Answer)).toBe(true);
  expect(nobodyElseSees(showsFile('everyone') as Answer)).toBe(false);
  const sharing = (already: boolean) =>
    ({
      ask: true,
      mark: 'm',
      effects: { operation: 'setEditionSharing', book, shared: true, already },
    }) as unknown as Answer;
  expect(nobodyElseSees(sharing(true))).toBe(true);
  expect(nobodyElseSees(sharing(false))).toBe(false);
});

test('an older server that can’t say who will see it isn’t asked, and other refusals are passed on', async () => {
  const none = against(
    () => [404, { error: { code: 'not_found', message: 'No such endpoint.' } }],
    9,
  );
  expect(await askWhoWillSee(none.client, file, 'share')).toBeNull();
  // Its level is known by now: the next one isn't even sent.
  expect(await askWhoWillSee(none.client, file, 'share')).toBeNull();
  expect(none.sent).toHaveLength(1);

  // It has previews, but not of this. That is known once it has said its level.
  const some = against(() => [200, {}], 17);
  await some.client.status();
  expect(await askWhoWillSee(some.client, file, 'show')).toBeNull();
  expect(some.sent).toHaveLength(1);

  const gone = against(() => [404, { error: { code: 'not_found', message: 'No such file.' } }]);
  await expect(askWhoWillSee(gone.client, file, 'share')).rejects.toThrow('No such file.');
  const now = against(() => [200, showsFile('everyone')]);
  expect(await askWhoWillSee(now.client, file, 'show')).toMatchObject({ mark: 'm1' });
});

test('summaries and notes are shared only with a server that knows of it', () => {
  expect(canShareOne('file', undefined)).toBe(true);
  expect(canShareOne('item', undefined)).toBe(false);
  expect(canShareOne('item', 23)).toBe(false);
  expect(canShareOne('item', 24)).toBe(true);
});

test('the server’s refusals are told apart', async () => {
  const says = async (code: string) => {
    const { client } = against(() => [409, { error: { code, message: 'No.' } }]);
    return changeWhoSees(client, file, 'hide').catch((e: unknown) => e);
  };
  expect(isLastShared(await says('last_shared'))).toBe(true);
  expect(changedSince(await says('last_shared'))).toBe(false);
  expect(changedSince(await says('changed'))).toBe(true);
});

test('only what Carrel itself answers says that it was done, or that it wasn’t', async () => {
  const change = (status: number, body: unknown, what: 'share' | 'keep' | 'hide' = 'share') =>
    changeWhoSees(against(() => [status, body]).client, file, what, 'm').then(
      () => 'done',
      (e: unknown) => (wasRefused(e) ? 'refused' : 'not known'),
    );
  expect(await change(200, { id: 'e1', shared: true })).toBe('done');
  expect(await change(200, { id: 'e1' }, 'keep')).toBe('done');
  // Something in between, or about something else, or it isn't so.
  for (const body of [{}, null, 'OK', { status: 'ok' }, { id: 'e2', shared: true }, { id: 'e1' }])
    expect(await change(200, body), JSON.stringify(body)).toBe('not known');
  expect(await change(200, { id: 'e1', shared: true }, 'keep')).toBe('not known');
  expect(await change(200, { id: 'e1' }, 'hide')).toBe('not known');

  const error = (code: string) => ({ error: { code, message: 'No.' } });
  expect(await change(403, error('forbidden'))).toBe('refused');
  expect(await change(409, error('last_shared'))).toBe('refused');
  // (Its own words for what it can't say, and those of others.)
  for (const [status, code] of [
    [403, 'access_denied'],
    [404, 'forbidden'],
    [429, 'rate_limited'],
    [500, 'internal'],
    [502, 'not_found'],
  ] as const)
    expect(await change(status, error(code)), code).toBe('not known');
  expect(await change(403, { message: 'Blocked' })).toBe('not known');
});

test('a book is gone, or shared, only when Carrel says so', () => {
  expect(isGone(new ApiError(404, 'not_found', ''))).toBe(true);
  expect(isGone(new ApiError(403, 'forbidden', ''))).toBe(true);
  for (const [status, code] of [
    [404, 'http_404'],
    [403, 'blocked'],
    [404, 'server_too_old'],
    [0, 'network_error'],
  ] as const)
    expect(isGone(new ApiError(status, code, '')), code).toBe(false);
  expect(booksAnswer({ failed: ['b'] }, ['a', 'b'])).toEqual({ failed: ['b'] });
  for (const answer of [undefined, '', {}, { failed: 'no' }, { failed: ['c'] }])
    expect(() => booksAnswer(answer, ['a', 'b'])).toThrow('Your server didn’t answer');
});

const others = (over: object = {}) => ({
  id: 'b1',
  ...book,
  already: false,
  hidden: [],
  readAlongs: [],
  files: [{ id: 'e1', title: 'Emma', label: 'EPUB', kind: 'ebook', opens: true }],
  fingerprint: 'f1',
  ...over,
});
const wouldShare = (books: object[], mark = 'm1') => ({
  ask: true,
  mark,
  effects: { operation: 'setBookSharing', shared: true, books, undo: { how: 'opposite' } },
});

test('what others will see of a book is asked first, and an older server shares without the list', async () => {
  const now = against(() => [200, wouldShare([others()])]);
  expect((await askWhatOthersWillSee(now.client, ['b1']))?.get('b1')?.fingerprint).toBe('f1');

  // It answers, but without the files: a list that leaves them out would say too little.
  const some = against(() => [200, wouldShare([others({ files: undefined })])], 22);
  expect(await askWhatOthersWillSee(some.client, ['b1'])).toBeNull();
  // It has previews, but not of this.
  const none = against(() => [400, { error: { code: 'invalid', message: 'No.' } }], 17);
  expect(await askWhatOthersWillSee(none.client, ['b1'])).toBeNull();
  expect(await askWhatOthersWillSee(none.client, ['b1'])).toBeNull();
  expect(none.sent).toHaveLength(1);

  const fails = against(() => [500, { error: { code: 'internal', message: 'Oh no.' } }]);
  await expect(askWhatOthersWillSee(fails.client, ['b1'])).rejects.toThrow('Oh no.');
});

test('only what was on screen is shared, with the mark of the last look', async () => {
  let inIt = others();
  const { client, sent } = against(({ path }) =>
    path.endsWith('/preview') ? [200, wouldShare([inIt], 'm2')] : [200, { failed: [] }],
  );
  const shown = (await askWhatOthersWillSee(client, ['b1']))!;
  await shareAsShown(client, ['b1'], shown);
  expect(sent.at(-1)).toMatchObject({ body: { bookIds: ['b1'], shared: true }, mark: 'm2' });

  inIt = others({ fingerprint: 'f2' });
  sent.length = 0;
  const refused = await shareAsShown(client, ['b1'], shown).catch((e: unknown) => e);
  expect(changedSince(refused)).toBe(true);
  await expect(shareAsShown(client, ['b1'], new Map())).rejects.toThrow('It changed');
  expect(sent.every((s) => s.path.endsWith('/preview'))).toBe(true);
});
