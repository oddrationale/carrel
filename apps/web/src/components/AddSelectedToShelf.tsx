import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { allShelves, type BookSummary, type Shelf } from '@carrel/shared';
import { api, errorMessage, invalidateLibrary, qk } from '../lib/api';
import { plural } from '../lib/format';
import { Dialog } from './Dialog';
import { ShelfChoices } from './ShelfChoices';
import { useSnack } from './Snackbar';

/** Which shelf the selected books go on. */
export function PickShelfDialog({
  onPick,
  onClose,
}: {
  onPick: (shelf: Shelf) => void;
  onClose: () => void;
}) {
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves });
  const choices = allShelves(shelves.data);
  return (
    <Dialog
      open
      title="Add to shelf"
      onClose={onClose}
      footer={
        <>
          <span className="flex-1" />
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
        </>
      }
    >
      {shelves.isPending ? (
        <p>Loading…</p>
      ) : shelves.isError ? (
        <p role="alert">{errorMessage(shelves.error)}</p>
      ) : choices.length ? (
        <div className="max-h-[50dvh] overflow-auto">
          <ShelfChoices shelves={choices} headingClass="px-4 pb-1 pt-2">
            {(item) => (
              <button className="row" key={item.id} type="button" onClick={() => onPick(item)}>
                <span className="grow truncate">{item.name}</span>
              </button>
            )}
          </ShelfChoices>
        </div>
      ) : (
        <p>No shelves yet.</p>
      )}
    </Dialog>
  );
}

/** Takes the selected books off the shelf they're shown on. */
export function TakeOffShelfDialog({
  shelf,
  books,
  onClose,
  onDone,
}: {
  shelf: Shelf;
  books: BookSummary[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const say = useSnack();

  async function takeOff() {
    setRunning(true);
    setError(undefined);
    try {
      for (const book of books) await api.removeFromShelf(shelf.id, book.id);
      say(`Removed ${plural(books.length, 'book')} from ${shelf.name}.`);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setRunning(false);
    } finally {
      void invalidateLibrary();
    }
  }

  return (
    <Dialog
      open
      title={`Remove from ${shelf.name}?`}
      onClose={() => !running && onClose()}
      footer={
        <>
          <span className="flex-1" />
          <button className="btn" type="button" onClick={onClose} disabled={running}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            type="button"
            onClick={() => void takeOff()}
            disabled={running}
          >
            {running ? 'Removing…' : `Remove ${plural(books.length, 'book')}`}
          </button>
        </>
      }
    >
      <p>
        The books stay in {shelf.shared ? 'the' : 'your'} library.
        {shelf.shared && ' This changes the shelf for everyone.'}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-danger">
          {error}
        </p>
      )}
    </Dialog>
  );
}
