import { useState } from 'react';
import { shareMany, sharingWords, type BookSummary, type Shelf } from '@carrel/shared';
import { api, ApiError, errorMessage, invalidateLibrary, queryClient } from '../lib/api';
import { plural } from '../lib/format';
import { putOnShelf, whyNotShelved } from '../lib/shelving';
import { Dialog } from './Dialog';
import { useSnack } from './Snackbar';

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
  const [ticked, setTicked] = useState(new Set<string>());
  // Shared from here already, when the rest didn't work.
  const [sharedNow, setSharedNow] = useState(new Set<string>());
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  const own = shelf.shared ? books.filter((b) => !b.shared && !sharedNow.has(b.id)) : [];
  const ready = books.filter((b) => !own.includes(b));
  const chosen = own.filter((b) => ticked.has(b.id));

  async function save(share: BookSummary[]) {
    setRunning(true);
    setError(undefined);
    const ids = [...ready, ...share].map((b) => b.id);
    try {
      if (share.length) {
        const r = await shareMany(
          share.map((b) => b.id),
          {
            send: (some) => api.shareBooks(some, true),
            isGone: (e) => e instanceof ApiError && (e.status === 404 || e.status === 403),
          },
        );
        setSharedNow((before) => new Set([...before, ...r.done]));
        void queryClient.invalidateQueries({ queryKey: ['study'] });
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
    const all = chosen.length === own.length;
    return (
      <Dialog
        key="review"
        open
        onClose={close}
        title="Share and add to the shelf?"
        footer={
          <>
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
              disabled={running || !chosen.length}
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
          {sharingWords(chosen.length ? chosen : own, true).text.map((t) => (
            <p key={t}>{t}</p>
          ))}
          <button
            type="button"
            className="btn btn-sm self-start"
            disabled={running}
            onClick={() => setTicked(new Set(all ? [] : own.map((b) => b.id)))}
          >
            {all ? 'Untick all' : `Tick all ${own.length}`}
          </button>
          <ul className="-mx-6 flex flex-col" aria-label="Your books to share">
            {own.map((b) => (
              <li
                key={b.id}
                // Hundreds of rows: only those in view are drawn.
                style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 48px' }}
              >
                <label className="row !min-h-12 cursor-pointer !rounded-none !px-6">
                  <input
                    type="checkbox"
                    className="size-5 flex-none accent-[var(--color-primary)]"
                    checked={ticked.has(b.id)}
                    disabled={running}
                    onChange={() => {
                      const next = new Set(ticked);
                      if (!next.delete(b.id)) next.add(b.id);
                      setTicked(next);
                    }}
                  />
                  <span className="grow">
                    <span className="truncate">{b.title}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {failed}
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
                  {b.title}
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
