import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronUp, X } from 'lucide-react';
import { booksForShelf, sharingSelection, type BookSummary, type Shelf } from '@carrel/shared';
import { api, errorMessage, invalidateLibrary, qk } from '../lib/api';
import { everyBook } from '../lib/every-book';
import { plural } from '../lib/format';
import { useRunsServer } from '../lib/me';
import { libraryHomeOptions } from '../lib/library-queries';
import { putOnShelf, whyNotShelved } from '../lib/shelving';
import { ShelfSelectionDialog } from './AddSelectedToShelf';
import { useBookSelection } from './BookSelection';
import { SelectedBooks } from './SelectedBooks';
import { SharingDialog } from './SharingDialog';
import { ShelveDialog } from './ShelveDialog';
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
  const { state, dispatch, end, version, destination } = selection;
  const picked = [...state.books.values()];
  const [listing, setListing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const leaveOut = (ids: string[]) => dispatch({ type: 'remove', ids });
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

  /** Puts what was chosen on the shelf it was chosen for. Books of one's own are asked about first. */
  async function shelve() {
    if (!destination) return;
    const { shelf } = destination;
    if (shelf.shared && picked.some((b) => !b.shared)) return setAsking(true);
    const ids = picked.map((b) => b.id);
    setSaving(true);
    try {
      await putOnShelf(shelf.id, ids);
      say(`Added ${plural(ids.length, 'book')} to ${shelf.name}.`);
      end();
    } catch (e) {
      const { text, gone } = await whyNotShelved(e, ids);
      say(text);
      leaveOut(gone);
    } finally {
      void invalidateLibrary();
      setSaving(false);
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
            onClick={() => void shelve()}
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
            Share with everyone here…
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
          <button type="button" className="btn btn-sm" onClick={() => setShelfAction('add')}>
            Add to shelf…
          </button>
        )}
        {!destination && canRemove && (
          <button type="button" className="btn btn-sm" onClick={() => setShelfAction('remove')}>
            Take off shelf…
          </button>
        )}
        {!!total && allNote && (
          <p className="basis-full px-2 pb-1 text-caption text-text-muted">{allNote}</p>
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
      {asking && destination && (
        <ShelveDialog
          shelf={destination.shelf}
          books={picked}
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            end();
          }}
          onGone={leaveOut}
        />
      )}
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
          onGone={leaveOut}
        />
      )}
    </>
  );
}
