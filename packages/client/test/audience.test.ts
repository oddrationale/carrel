import { expect, test } from 'vite-plus/test';
import {
  ApiError,
  bookWithAudience,
  editionSeenBy,
  isUnsure,
  wasRefused,
  type BookDetail,
} from '../src/index.js';

const ada = { id: 'a', name: 'Ada' };
const make = (extra: Partial<BookDetail> = {}) =>
  ({
    id: 'b',
    shared: true,
    editions: [
      { id: 'came', title: 'Emma' },
      { id: 'mine', title: 'Emma, annotated', hidden: true },
      { id: 'adas', title: 'Emma, scanned', hidden: true, addedBy: ada },
    ],
    derived: [{ id: 'notes', kind: 'summary', title: 'Notes' }],
    sharedDerived: [{ id: 'theirs', kind: 'summary', title: 'Hers', by: ada }],
    onlyYou: 1,
    ...extra,
  }) as unknown as BookDetail;
const file = (b: BookDetail, id: string) => b.editions.find((e) => e.id === id)!;

test('a kept book says at once who sees a file, and lists how many only this person sees', () => {
  const shown = bookWithAudience(make(), { type: 'file', id: 'mine' }, {});
  expect(editionSeenBy(shown, file(shown, 'mine')).who).toBe('everyone');
  expect(shown.onlyYou).toBeUndefined();
  expect(shown.editions.map((e) => e.title)).toEqual(make().editions.map((e) => e.title));

  const hidden = bookWithAudience(shown, { type: 'file', id: 'came' }, { hidden: true });
  expect(hidden.onlyYou).toBe(1);
  // (Ada still sees her own.)
  expect(editionSeenBy(hidden, file(hidden, 'adas')).label).toBe('You and Ada');

  const [notes] = bookWithAudience(
    make(),
    { type: 'item', id: 'notes' },
    { shared: true },
  ).derived!;
  expect(notes!.shared).toBe(true);
  const [theirs] = bookWithAudience(
    make(),
    { type: 'item', id: 'theirs' },
    { hidden: true },
  ).sharedDerived!;
  expect(theirs).toMatchObject({ hidden: true, by: ada });
});

test('while it isn’t known who sees a file, it isn’t among those that only this person sees', () => {
  const one = { type: 'file', id: 'mine' } as const;
  const unsure = bookWithAudience(make(), one, 'unsure');
  expect(isUnsure(file(unsure, 'mine'))).toBe(true);
  expect(unsure.onlyYou).toBeUndefined();
  // Refused: as it was. Answered: as the server says.
  expect(bookWithAudience(unsure, one, 'asBefore')).toEqual(make());
  const known = bookWithAudience(unsure, one, { hidden: true });
  expect(isUnsure(file(known, 'mine'))).toBe(false);
  expect(known.onlyYou).toBe(1);
});

test('only Carrel’s own refusal means that nothing was changed', () => {
  expect(wasRefused(new ApiError(409, 'last_shared', ''))).toBe(true);
  expect(wasRefused(new ApiError(404, 'not_found', ''))).toBe(true);
  for (const e of [
    new ApiError(0, 'network_error', ''),
    // A proxy, or the sign-in page of a hotel.
    new ApiError(403, 'http_403', ''),
    new ApiError(502, 'http_502', ''),
    new ApiError(500, 'internal', ''),
    new Error('aborted'),
  ])
    expect(wasRefused(e)).toBe(false);
});
