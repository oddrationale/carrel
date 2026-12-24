import {
  changeBookSelection,
  emptyBookSelection,
  type BookSelectionAction,
  type BookSummary,
  type Shelf,
} from '@carrel/shared';
import { expect, it } from 'vite-plus/test';
import { forShelf, type Destination } from '../../mobile/src/lib/destination';

/** Choosing books for a shelf in the Android app. */
const book = (id: string) => ({ id, title: id }) as unknown as BookSummary;
const [there, one, two] = [book('there'), book('one'), book('two')];
const shelf: Destination = {
  shelf: { id: 'shelf', name: 'Travel' } as unknown as Shelf,
  taken: new Set(['there']),
};
const chosen = (destination: Destination | undefined, ...actions: BookSelectionAction[]) =>
  [
    ...actions
      .reduce((state, action) => {
        const holds = forShelf(destination, action);
        return holds ? changeBookSelection(state, holds) : state;
      }, emptyBookSelection)
      .books.keys(),
  ].sort();

it('leaves out those on the shelf already, tapped or with all of a list', () => {
  expect(chosen(shelf, { type: 'toggle', book: there })).toEqual([]);
  expect(chosen(shelf, { type: 'add', books: [there, one, two] })).toEqual(['one', 'two']);
});

it('takes any book when it isn’t for a shelf, and always lets go of one', () => {
  expect(chosen(undefined, { type: 'add', books: [there, one] })).toEqual(['one', 'there']);
  expect(
    chosen(
      shelf,
      { type: 'start' },
      { type: 'add', books: [one, two] },
      { type: 'toggle', book: one },
      { type: 'remove', ids: ['two'] },
    ),
  ).toEqual([]);
});
