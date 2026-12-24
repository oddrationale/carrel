import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  NOTHING_TO_SHARE,
  shareMany,
  sharingWords,
  type BookSummary,
  type Shelf,
} from '@carrel/shared';
import { ApiError, errorMessage, invalidateLibrary, queryClient } from '../lib/api';
import { plural } from '../lib/format';
import {
  CHANGED_SINCE,
  changedSince,
  lookAtSharing,
  PREVIEW_QUERY,
  sameAsSeen,
  shareAsShown,
  type SharingBook,
} from '../lib/share-preview';
import { putOnShelf, whyNotShelved } from '../lib/shelving';
import { Dialog } from './Dialog';
import { SeenOfBook } from './SharingPreview';
import { useSnack } from './Snackbar';
import { Spinner } from './ui';

/** How many titles are named before "and 3 more". */
const NAMED = 5;

/**
 * Asks before books go on a shelf, and then puts them there. A shared shelf takes only shared books: of one's own
 * that aren't, nothing is shared unless it is ticked here.
 */
export function ShelveDialog({
  shelf,
  books,
  onClose,
  onBack,
  onDone,
  onGone,
}: {
  shelf: Shelf;
  /** Those to put on it: none of them is there yet. */
  books: BookSummary[];
  onClose: () => void;
  /** To the choice of shelves, where there was one */
  onBack?: () => void;
  onDone: () => void;
  /** Some of them aren't in the library any more. */
  onGone?: (ids: string[]) => void;
}) {
  const say = useSnack();
  const [review, setReview] = useState(false);
  /** Which are ticked, each with what was on screen then: a tick counts for that and nothing else. */
  const [ticked, setTicked] = useState(new Map<string, SharingBook>());
  // Shared from here already, when the rest didn't work.
  const [sharedNow, setSharedNow] = useState(new Set<string>());
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const own = shelf.shared ? books.filter((b) => !b.shared && !sharedNow.has(b.id)) : [];
  const ready = books.filter((b) => !own.includes(b));
  // What everyone would see of one's own, listed under each before it can be ticked.
  const look = useQuery({
    queryKey: ['preview', 'setBookSharing', own.map((b) => b.id)],
    queryFn: () => lookAtSharing(own.map((b) => b.id)),
    enabled: review && !running && own.length > 0,
    ...PREVIEW_QUERY,
  });
  const shown = look.data;
  const stillTicked = (id: string) => {
    const seen = shown?.get(id);
    return !!seen && !seen.cannot && ticked.has(id) && sameAsSeen(seen, ticked.get(id));
  };
  /** Ticked for something else than it is now */
  const unticked = own.some(
    (b) => ticked.has(b.id) && shown?.has(b.id) && !sameAsSeen(shown.get(b.id)!, ticked.get(b.id)),
  );
  const titleOf = (b: BookSummary) => shown?.get(b.id)?.title ?? b.title;
  /** Those that can be ticked */
  const can = own.filter((b) => shown?.get(b.id) && !shown.get(b.id)!.cannot);
  const chosen = can.filter((b) => stillTicked(b.id));

  async function save(share: BookSummary[]) {
    setRunning(true);
    setError(undefined);
    const ids = [...ready, ...share].map((b) => b.id);
    try {
      if (share.length) {
        const r = await shareMany(
          share.map((b) => b.id),
          {
            send: (some, givenUp) => shareAsShown(some, shown!, givenUp),
            isGone: (e) => e instanceof ApiError && (e.status === 404 || e.status === 403),
          },
        );
        setSharedNow((before) => new Set([...before, ...r.done]));
        void queryClient.invalidateQueries({ queryKey: ['study'] });
        if (changedSince(r.error)) {
          // Back at the list, which is read again.
          void look.refetch();
          setError(CHANGED_SINCE);
          return;
        }
        if (r.left.length) {
          const why = r.error === undefined ? '' : ` ${errorMessage(r.error)}`;
          setError(
            `${plural(r.left.length, 'book')} couldn’t be shared, so nothing was added to the shelf.${why}`,
          );
          return;
        }
      }
      await putOnShelf(shelf.id, ids);
      const also = share.length ? ` Everyone here sees ${share.length} more.` : '';
      say(`Added ${plural(ids.length, 'book')} to ${shelf.name}.${also}`);
      onDone();
    } catch (e) {
      const { text, gone } = await whyNotShelved(e, ids);
      setError(text);
      if (gone.length) onGone?.(gone);
    } finally {
      void invalidateLibrary();
      setRunning(false);
    }
  }

  const failed = error && (
    <p role="alert" className="text-danger">
      {error}
    </p>
  );
  const close = () => !running && onClose();

  if (review) {
    const all = chosen.length === can.length;
    return (
      <Dialog
        key="review"
        open
        onClose={close}
        title="Share and add to the shelf?"
        footer={
          <>
            {/* (Here, where it's in sight however far down the list one is.) */}
            {(unticked || error === CHANGED_SINCE) && (
              <p className="basis-full text-caption text-warning" role="alert">
                {unticked
                  ? 'Some of those you ticked have changed since, so they’re not ticked any more. Look again.'
                  : error}
              </p>
            )}
            <span className="flex-1" />
            <button
              type="button"
              className="btn"
              disabled={running}
              onClick={() => setReview(false)}
            >
              Back
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={running || !chosen.length || look.isFetching}
              onClick={() => void save(chosen)}
            >
              {chosen.length
                ? `Share ${chosen.length} and add ${ready.length + chosen.length}`
                : 'Share and add'}
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-body">
          {sharingWords(
            (chosen.length ? chosen : own).map((b) => ({ title: titleOf(b) })),
            true,
          ).text.map((t) => (
            <p key={t}>{t}</p>
          ))}
          {shown ? (
            <>
              <p>Under each book is what everyone will see.</p>
              {can.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm self-start"
                  disabled={running}
                  onClick={() =>
                    setTicked(new Map(all ? [] : can.map((b) => [b.id, shown.get(b.id)!])))
                  }
                >
                  {all ? 'Untick all' : `Tick all ${can.length}`}
                </button>
              )}
            </>
          ) : look.isError ? (
            <div className="flex flex-col items-start gap-2">
              <p className="text-danger" role="alert">
                {errorMessage(look.error)}
              </p>
              <button type="button" className="btn btn-sm" onClick={() => void look.refetch()}>
                Try again
              </button>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-caption text-text-muted" role="status">
              <Spinner className="!h-4 !w-4" label="" /> Checking what everyone will see…
            </p>
          )}
          <ul className="-mx-6 flex flex-col" aria-label="Your books to share">
            {own.map((b) => {
              const seen = shown?.get(b.id);
              return (
                <li
                  key={b.id}
                  // Hundreds of rows: only those in view are drawn.
                  style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 64px' }}
                >
                  <label className="row !min-h-12 cursor-pointer !items-start !rounded-none !px-6">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-5 flex-none accent-[var(--color-primary)]"
                      checked={stillTicked(b.id)}
                      disabled={running || !seen || !!seen.cannot}
                      aria-describedby={seen ? `seen-of-${b.id}` : undefined}
                      onChange={() => {
                        const next = new Map(ticked);
                        if (stillTicked(b.id)) next.delete(b.id);
                        else next.set(b.id, seen!);
                        setTicked(next);
                      }}
                    />
                    <span className="grow">
                      <span className="break-words">{titleOf(b)}</span>
                    </span>
                  </label>
                  {shown && !seen && (
                    <p className="-mt-2 pr-6 pb-2 pl-[60px] text-caption text-text-muted">
                      This book isn’t in your library any more.
                    </p>
                  )}
                  {seen && (
                    <div id={`seen-of-${b.id}`} className="-mt-2 pr-6 pb-2 pl-[60px]">
                      {seen.cannot ? (
                        <p className="text-caption text-text-muted">
                          Can’t be shared. {NOTHING_TO_SHARE[seen.cannot]}
                        </p>
                      ) : (
                        <SeenOfBook book={seen} />
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {error !== CHANGED_SINCE && failed}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      key="ask"
      open
      onClose={close}
      title={`Add to ${shelf.name}?`}
      footer={
        <>
          <span className="flex-1" />
          {onBack && !sharedNow.size && (
            <button type="button" className="btn" disabled={running} onClick={onBack}>
              Other shelves
            </button>
          )}
          <button type="button" className="btn" disabled={running} onClick={onClose}>
            Close
          </button>
          {own.length > 0 && (
            <button
              type="button"
              className="btn"
              disabled={running}
              onClick={() => setReview(true)}
              data-autofocus={ready.length ? undefined : true}
            >
              Review what to share…
            </button>
          )}
          {ready.length > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={running}
              onClick={() => void save([])}
              data-autofocus
            >
              {running
                ? 'Adding…'
                : own.length
                  ? `Add the ${ready.length} shared`
                  : `Add ${plural(ready.length, 'book')}`}
            </button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3 text-body">
        {own.length ? (
          <>
            <p>
              {own.length === 1
                ? 'One of these books is only yours'
                : `${own.length} of these books are only yours`}
              , and a shared shelf takes only shared books. Nothing is shared unless you choose it.
            </p>
            <ul className="text-text-muted" aria-label="Only yours">
              {own.slice(0, NAMED).map((b) => (
                <li key={b.id} className="truncate">
                  {titleOf(b)}
                </li>
              ))}
              {own.length > NAMED && <li>and {own.length - NAMED} more</li>}
            </ul>
          </>
        ) : ready.length ? (
          <p>
            {plural(ready.length, 'book')} will go on it.
            {shelf.shared ? ' The shelf changes for everyone here.' : ''}
          </p>
        ) : (
          <p>They are all on this shelf already.</p>
        )}
        {failed}
      </div>
    </Dialog>
  );
}
