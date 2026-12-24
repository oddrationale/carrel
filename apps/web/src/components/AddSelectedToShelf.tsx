import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { booksForShelf, shelvesFor, type BookSummary, type Shelf } from '@carrel/shared';
import { api, errorMessage, invalidateLibrary, qk } from '../lib/api';
import { everyBook } from '../lib/every-book';
import { plural } from '../lib/format';
import { Dialog } from './Dialog';
import { ShelfChoices } from './ShelfChoices';
import { useSnack } from './Snackbar';

export function ShelfSelectionDialog({
  books,
  removeFrom,
  onClose,
  onDone,
}: {
  books: BookSummary[];
  removeFrom?: Shelf;
  onClose: () => void;
  onDone: () => void;
}) {
  const [shelf, setShelf] = useState(removeFrom);
  const [done, setDone] = useState(new Set<string>());
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const say = useSnack();
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves, enabled: !removeFrom });
  const fitting = shelvesFor(shelves.data, books);
  const members = useQuery({
    queryKey: qk.books({ shelf: shelf?.id, every: true }),
    queryFn: () => everyBook({ shelf: shelf!.id }),
    enabled: !!shelf,
  });
  const adding = !removeFrom;
  const applicable = booksForShelf(books, members, adding);
  const remaining = applicable?.filter((book) => !done.has(book.id)) ?? [];
  const verb = adding ? 'Add' : 'Take off';

  async function apply() {
    if (!shelf || !remaining.length) return;
    setRunning(true);
    setError(undefined);
    const changed = new Set(done);
    try {
      for (const book of remaining) {
        if (adding) await api.addToShelf(shelf.id, book.id);
        else await api.removeFromShelf(shelf.id, book.id);
        changed.add(book.id);
        setDone(new Set(changed));
      }
      say(
        adding
          ? `Added ${plural(changed.size, 'book')} to ${shelf.name}.`
          : `Took ${plural(changed.size, 'book')} off ${shelf.name}.`,
      );
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      if (changed.size) void invalidateLibrary();
      setRunning(false);
    }
  }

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
          {adding && shelf && !done.size && (
            <button
              className="btn"
              type="button"
              onClick={() => setShelf(undefined)}
              disabled={running}
            >
              Other shelves
            </button>
          )}
          <button className="btn" type="button" onClick={onClose} disabled={running}>
            Close
          </button>
          {shelf && remaining.length > 0 && (
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => void apply()}
              disabled={running}
            >
              {running ? `${done.size} changed…` : `${verb} ${plural(remaining.length, 'book')}`}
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
        ) : fitting.length ? (
          <div className="max-h-[50dvh] overflow-auto">
            <ShelfChoices shelves={fitting} headingClass="px-4 pb-1 pt-2">
              {(item) => (
                <button className="row" key={item.id} type="button" onClick={() => setShelf(item)}>
                  <span className="grow truncate">{item.name}</span>
                </button>
              )}
            </ShelfChoices>
            {!!shelves.data.shared?.length && !fitting.some((s) => s.shared) && (
              <p className="px-4 pt-2 text-caption text-text-muted">
                A shared shelf takes only shared books, and some of these aren’t.
              </p>
            )}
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
            : `${applicable.length} of ${books.length} selected. ${adding ? 'Books already on this shelf stay there.' : 'The books stay in your library.'}${shelf.shared ? ' The shelf changes for everyone here.' : ''}`}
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
