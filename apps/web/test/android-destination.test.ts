import {
  changeBookSelection,
  emptyBookSelection,
  type BookSelectionAction,
  type BookSummary,
  type Shelf,
} from '@carrel/shared';
import { describe, expect, it } from 'vite-plus/test';
import { forShelf, notForShelf, type Destination } from '../../mobile/src/lib/destination';

/** Choosing books for a shelf in the Android app. */
const book = (id: string, shared = false) => ({ id, title: id, shared }) as unknown as BookSummary;
const there = book('there', true);
const mine = book('mine');
const theirs = book('theirs', true);
const to = (shared: boolean): Destination => ({
  shelf: { id: 'shelf', name: 'Travel', shared } as unknown as Shelf,
  taken: new Set(['there']),
});
const chosen = (destination: Destination | undefined, ...actions: BookSelectionAction[]) =>
  [
    ...actions
      .reduce((state, action) => {
        const holds = forShelf(destination, action);
        return holds ? changeBookSelection(state, holds) : state;
      }, emptyBookSelection)
      .books.keys(),
  ].sort();

describe('choosing books for a shelf', () => {
  it('leaves out those on it already, tapped or with all of a list', () => {
    expect(chosen(to(false), { type: 'toggle', book: there })).toEqual([]);
    expect(chosen(to(false), { type: 'add', books: [there, mine, theirs] })).toEqual([
      'mine',
      'theirs',
    ]);
    expect(notForShelf(to(false), there)).toBe('On this shelf');
    expect(notForShelf(to(false), mine)).toBeNull();
  });

  it('takes only shared books for a shared shelf', () => {
    expect(chosen(to(true), { type: 'add', books: [there, mine, theirs] })).toEqual(['theirs']);
    expect(chosen(to(true), { type: 'toggle', book: mine })).toEqual([]);
    expect(notForShelf(to(true), mine)).toBe('Share it first');
  });

  it('takes any book when it isn’t for a shelf, and always lets go of one', () => {
    expect(chosen(undefined, { type: 'add', books: [there, mine] })).toEqual(['mine', 'there']);
    expect(
      chosen(
        to(false),
        { type: 'start' },
        { type: 'add', books: [mine, theirs] },
        { type: 'toggle', book: mine },
        { type: 'remove', ids: ['theirs'] },
      ),
    ).toEqual([]);
  });
});
