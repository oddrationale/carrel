import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { booksForShelf, sharingSelection, type BookSummary, type Shelf } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { everyBook } from '../lib/every-book';
import { useRunsServer } from '../lib/me';
import { libraryHomeOptions } from '../lib/library-queries';
import { ShelfSelectionDialog } from './AddSelectedToShelf';
import { useBookSelection } from './BookSelection';
import { SharingDialog } from './SharingDialog';
import { useSnack } from './Snackbar';

export function BookSelectionBar({
  total = 0,
  all,
  allNote,
  shelf,
}: {
  total?: number;
  all?: (current: () => boolean) => Promise<BookSummary[]>;
  allNote?: string;
  shelf?: Shelf;
}) {
  const selection = useBookSelection();
  return selection?.state.active ? (
    <ActiveBar total={total} all={all} allNote={allNote} shelf={shelf} selection={selection} />
  ) : null;
}

function ActiveBar({
  total,
  all,
  allNote,
  shelf,
  selection,
}: {
  total: number;
  all?: (current: () => boolean) => Promise<BookSummary[]>;
  allNote?: string;
  shelf?: Shelf;
  selection: NonNullable<ReturnType<typeof useBookSelection>>;
}) {
  const { state, dispatch, end, version } = selection;
  const picked = [...state.books.values()];
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const [ask, setAsk] = useState<{ share: boolean; books: BookSummary[]; note?: string }>();
  const [shelfAction, setShelfAction] = useState<'add' | 'remove'>();
  const say = useSnack();
  const home = useQuery(libraryHomeOptions).data;
  const runsServer = useRunsServer();
  const people = useQuery({
    queryKey: qk.people,
    queryFn: api.people,
    enabled: !!runsServer && home?.ownCount !== undefined && home.hasOtherPeople === undefined,
  }).data;
  const canShare =
    home?.hasOtherPeople ??
    (home?.ownCount !== undefined &&
      (runsServer === false ||
        (people?.people.filter((person) => !person.removedAt).length ?? 0) > 1));
  const share = sharingSelection(picked, true);
  const stop = sharingSelection(picked, false);
  const onShelf = useQuery({
    queryKey: qk.books({ shelf: shelf?.id, every: true }),
    queryFn: () => everyBook({ shelf: shelf!.id }),
    enabled: !!shelf && !!picked.length,
  });
  const canRemove = !!booksForShelf(picked, onShelf, false)?.length;

  async function selectAll() {
    if (!all || loadingRef.current) return;
    const started = version.current;
    const current = () => started === version.current;
    loadingRef.current = true;
    setLoading(true);
    try {
      const books = await all(current);
      if (current()) dispatch({ type: 'add', books });
    } catch (err) {
      if (current()) say(errorMessage(err, 'Couldn’t select these books. Try again.'));
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }

  return (
    <>
      <aside
        className="fixed inset-x-4 z-30 mx-auto flex max-w-[780px] flex-wrap items-center gap-x-2 gap-y-1 rounded-[18px] border border-border bg-surface p-2 shadow-md"
        style={{ bottom: 'var(--snack-bottom)' }}
        aria-label="Selected books"
        data-testid="selection-bar"
      >
        <button type="button" className="iconbtn" aria-label="Stop selecting" onClick={end}>
          <X size={20} />
        </button>
        <p className="mr-auto text-body-strong" role="status" data-testid="selected-count">
          {picked.length} selected
        </p>
        {!!total && all && (
          <button
            type="button"
            className="btn btn-sm btn-text"
            onClick={() => void selectAll()}
            disabled={loading}
          >
            {loading ? 'Selecting…' : `Select all ${total}`}
          </button>
        )}
        {canShare && share.applicable.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setAsk({ share: true, books: share.applicable, note: share.note })}
          >
            Share with everyone…
          </button>
        )}
        {canShare && stop.applicable.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setAsk({ share: false, books: stop.applicable, note: stop.note })}
          >
            Stop sharing…
          </button>
        )}
        {picked.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={() => setShelfAction('add')}>
            Add to a shelf…
          </button>
        )}
        {canRemove && (
          <button type="button" className="btn btn-sm" onClick={() => setShelfAction('remove')}>
            Take off this shelf…
          </button>
        )}
        {!!total && allNote && (
          <p className="basis-full px-2 pb-1 text-caption text-text-muted">{allNote}</p>
        )}
      </aside>
      {ask && (
        <SharingDialog
          {...ask}
          onClose={() => setAsk(undefined)}
          onDone={end}
          onChanged={(ids) => dispatch({ type: 'remove', ids })}
        />
      )}
      {shelfAction && (
        <ShelfSelectionDialog
          books={picked}
          removeFrom={shelfAction === 'remove' ? shelf : undefined}
          onClose={() => setShelfAction(undefined)}
          onDone={end}
        />
      )}
    </>
  );
}
