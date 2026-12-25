import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronUp, X } from 'lucide-react';
import { shelve as shelving } from '@carrel/client';
import { booksOnShelf, sharingSelection, type BookSummary, type Shelf } from '@carrel/shared';
import { api, errorMessage, invalidateLibrary, qk } from '../lib/api';
import { everyBook } from '../lib/every-book';
import { useRunsServer } from '../lib/me';
import { libraryHomeOptions } from '../lib/library-queries';
import { PickShelfDialog, TakeOffShelfDialog } from './AddSelectedToShelf';
import { useBookSelection } from './BookSelection';
import { SelectedBooks } from './SelectedBooks';
import { SharingDialog, type AskSharing } from './SharingDialog';
import { useSnack } from './Snackbar';

export function BookSelectionBar({
  total = 0,
  all,
  shelf,
}: {
  total?: number;
  all?: (current: () => boolean) => Promise<BookSummary[]>;

  shelf?: Shelf;
}) {
  const selection = useBookSelection();
  return selection?.state.active ? (
    <ActiveBar total={total} all={all} shelf={shelf} selection={selection} />
  ) : null;
}

function ActiveBar({
  total,
  all,
  shelf,
  selection,
}: {
  total: number;
  all?: (current: () => boolean) => Promise<BookSummary[]>;

  shelf?: Shelf;
  selection: NonNullable<ReturnType<typeof useBookSelection>>;
}) {
  const { state, dispatch, end, version, destination } = selection;
  const picked = [...state.books.values()];
  const [listing, setListing] = useState(false);
  const [saving, setSaving] = useState(false);
  const leaveOut = (ids: string[]) => dispatch({ type: 'remove', ids });
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const [ask, setAsk] = useState<AskSharing>();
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
  const onIt = booksOnShelf(picked, onShelf) ?? [];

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
      if (current()) say(errorMessage(err, 'Can’t select these books. Try again.'));
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }

  /** Puts what was chosen on a shelf. A shared one takes only shared books: about one's own it asks first. */
  function shelve(shelf: Shelf) {
    const own = shelf.shared ? picked.filter((b) => !b.shared) : [];
    const ready = picked.filter((b) => !own.includes(b)).map((b) => b.id);
    const add = (ids: string[], shared: number) => void put(shelf, [...ready, ...ids], shared);
    if (own.length)
      setAsk({ share: true, books: own, shelf: { name: shelf.name, ready: ready.length, add } });
    else add([], 0);
  }
  async function put(shelf: Shelf, ids: string[], shared: number) {
    setSaving(true);
    const { done, text, gone } = await shelving(api, shelf, ids, shared, (e) => errorMessage(e));
    setSaving(false);
    say(text);
    void invalidateLibrary();
    if (done) end();
    else leaveOut(gone);
  }

  return (
    <>
      <aside
        className="fixed inset-x-4 z-30 mx-auto flex max-w-[780px] flex-wrap items-center gap-x-2 gap-y-1 rounded-[18px] border border-border bg-surface p-2 shadow-md"
        style={{ bottom: 'var(--snack-bottom)' }}
        aria-label="Selected books"
        data-testid="selection-bar"
      >
        <button
          type="button"
          className="iconbtn"
          aria-label={destination ? 'Cancel adding' : 'Stop selecting'}
          onClick={end}
          disabled={saving}
        >
          <X size={20} />
        </button>
        <p className="mr-auto text-body-strong" role="status" data-testid="selected-count">
          {picked.length ? (
            <button
              type="button"
              className="flex min-h-11 items-center gap-1 rounded-[10px] px-1"
              aria-haspopup="dialog"
              title="See the titles"
              onClick={() => setListing(true)}
            >
              {picked.length} selected
              <ChevronUp size={18} className="text-text-muted" aria-hidden />
            </button>
          ) : (
            <span className="flex min-h-11 items-center px-1">0 selected</span>
          )}
        </p>
        {!!total && all && (
          <button
            type="button"
            className="btn btn-sm btn-text"
            onClick={() => void selectAll()}
            disabled={loading}
          >
            {/* (Those on the shelf already are left out, so their number isn't the view's.) */}
            {loading ? 'Selecting…' : destination ? 'Select all' : `Select all ${total}`}
          </button>
        )}
        {destination && (
          <button
            type="button"
            // (A phone has no room beside the count, and a shelf's name can be long.)
            className="btn btn-sm btn-primary min-w-0 max-sm:basis-full sm:max-w-[280px]"
            disabled={!picked.length || saving}
            onClick={() => shelve(destination.shelf)}
          >
            <span className="truncate">
              {saving ? 'Adding…' : `Add to ${destination.shelf.name}`}
            </span>
          </button>
        )}
        {!destination && canShare && share.applicable.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setAsk({ share: true, books: share.applicable, note: share.note })}
          >
            Share with everyone…
          </button>
        )}
        {!destination && canShare && stop.applicable.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setAsk({ share: false, books: stop.applicable, note: stop.note })}
          >
            Stop sharing…
          </button>
        )}
        {!destination && picked.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={saving}
            onClick={() => setShelfAction('add')}
          >
            {saving ? 'Adding…' : 'Add to shelf…'}
          </button>
        )}
        {!destination && onIt.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={() => setShelfAction('remove')}>
            Remove from shelf…
          </button>
        )}
      </aside>
      {listing && picked.length > 0 && (
        <SelectedBooks
          books={picked}
          onlyMine={destination?.shelf.shared}
          onRemove={(id) => {
            leaveOut([id]);
            if (picked.length === 1) setListing(false);
          }}
          onClose={() => setListing(false)}
        />
      )}
      {ask && (
        <SharingDialog
          {...ask}
          onClose={() => setAsk(undefined)}
          onDone={end}
          onChanged={(ids) =>
            ask.shelf
              ? // (They wait for the shelf, as shared books.)
                dispatch({
                  type: 'add',
                  books: picked
                    .filter((b) => ids.includes(b.id))
                    .map((b) => ({ ...b, shared: true })),
                })
              : leaveOut(ids)
          }
        />
      )}
      {shelfAction === 'add' && (
        <PickShelfDialog
          onPick={(shelf) => {
            setShelfAction(undefined);
            shelve(shelf);
          }}
          onClose={() => setShelfAction(undefined)}
        />
      )}
      {shelfAction === 'remove' && shelf && (
        <TakeOffShelfDialog
          shelf={shelf}
          books={onIt}
          onClose={() => setShelfAction(undefined)}
          onDone={end}
        />
      )}
    </>
  );
}
