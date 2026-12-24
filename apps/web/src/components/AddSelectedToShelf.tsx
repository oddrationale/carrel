import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { allShelves, booksForShelf, type BookSummary, type Shelf } from '@carrel/shared';
import { api, errorMessage, invalidateLibrary, qk } from '../lib/api';
import { everyBook } from '../lib/every-book';
import { plural } from '../lib/format';
import { Dialog } from './Dialog';
import { ShelfChoices } from './ShelfChoices';
import { ShelveDialog } from './ShelveDialog';
import { useSnack } from './Snackbar';

/** For the selected books: pick a shelf and put them on it, or take them off the one they're shown on. */
export function ShelfSelectionDialog({
  books,
  removeFrom,
  onClose,
  onDone,
  onGone,
}: {
  books: BookSummary[];
  removeFrom?: Shelf;
  onClose: () => void;
  onDone: () => void;
  onGone?: (ids: string[]) => void;
}) {
  const [shelf, setShelf] = useState(removeFrom);
  const [done, setDone] = useState(new Set<string>());
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const say = useSnack();
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves, enabled: !removeFrom });
  const choices = allShelves(shelves.data);
  const members = useQuery({
    queryKey: qk.books({ shelf: shelf?.id, every: true }),
    queryFn: () => everyBook({ shelf: shelf!.id }),
    enabled: !!shelf,
  });
  const adding = !removeFrom;
  const applicable = booksForShelf(books, members, adding);
  const remaining = applicable?.filter((book) => !done.has(book.id)) ?? [];

  async function takeOff() {
    if (!shelf || !remaining.length) return;
    setRunning(true);
    setError(undefined);
    const changed = new Set(done);
    try {
      for (const book of remaining) {
        await api.removeFromShelf(shelf.id, book.id);
        changed.add(book.id);
        setDone(new Set(changed));
      }
      say(`Took ${plural(changed.size, 'book')} off ${shelf.name}.`);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      if (changed.size) void invalidateLibrary();
      setRunning(false);
    }
  }

  if (adding && shelf && applicable)
    return (
      <ShelveDialog
        shelf={shelf}
        books={applicable}
        onClose={onClose}
        onBack={() => setShelf(undefined)}
        onDone={onDone}
        onGone={onGone}
      />
    );

  return (
    <Dialog
      open
      title={
        shelf ? (adding ? `Add to ${shelf.name}?` : `Take off ${shelf.name}?`) : 'Add to shelf'
      }
      onClose={() => !running && onClose()}
      footer={
        <>
          <span className="flex-1" />
          <button className="btn" type="button" onClick={onClose} disabled={running}>
            Close
          </button>
          {!adding && remaining.length > 0 && (
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => void takeOff()}
              disabled={running}
            >
              {running ? `${done.size} changed…` : `Take off ${plural(remaining.length, 'book')}`}
            </button>
          )}
        </>
      }
    >
      {!shelf ? (
        shelves.isPending ? (
          <p>Loading shelves…</p>
        ) : shelves.isError ? (
          <p role="alert">{errorMessage(shelves.error)}</p>
        ) : choices.length ? (
          <div className="max-h-[50dvh] overflow-auto">
            <ShelfChoices shelves={choices} headingClass="px-4 pb-1 pt-2">
              {(item) => (
                <button className="row" key={item.id} type="button" onClick={() => setShelf(item)}>
                  <span className="grow truncate">{item.name}</span>
                </button>
              )}
            </ShelfChoices>
          </div>
        ) : (
          <p>Make a shelf from Shelves first.</p>
        )
      ) : members.isError ? (
        <p role="alert">{errorMessage(members.error)}</p>
      ) : !applicable ? (
        <p>Checking this shelf…</p>
      ) : (
        <p>
          {done.size > 0
            ? `${done.size} of ${done.size + remaining.length} changed.`
            : `${applicable.length} of ${books.length} selected. The books stay in your library.${shelf.shared ? ' The shelf changes for everyone here.' : ''}`}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-danger">
          {error}
        </p>
      )}
    </Dialog>
  );
}
