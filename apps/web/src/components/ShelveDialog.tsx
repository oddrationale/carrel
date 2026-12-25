import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NOTHING_TO_SHARE, sharingWords, type BookSummary, type Shelf } from '@carrel/shared';
import { BOOKS_NOT_KNOWN, sharedElsewhere } from '@carrel/client';
import { Check } from 'lucide-react';
import { errorMessage, invalidateLibrary, queryClient } from '../lib/api';
import { plural } from '../lib/format';
import { useListSays } from '../lib/how-sure';
import {
  CHANGED_SINCE,
  changedSince,
  lookAtSharing,
  PREVIEW_QUERY,
  sameAsSeen,
  shareBooks,
  type SharingBook,
} from '../lib/share-preview';
import { putOnShelf, whyNotShelved } from '../lib/shelving';
import { AgreeButton } from './AgreeButton';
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
  const says = useListSays();
  const [review, setReview] = useState(false);
  /** Which are ticked, each with what was on screen then: a tick counts for that and nothing else. */
  const [ticked, setTicked] = useState(new Map<string, SharingBook>());
  /** Those whose tick came off by itself, until the person ticks them again */
  const [tookOff, setTookOff] = useState(new Set<string>());
  /** That some of those chosen aren't in the library any more */
  const [goneLine, setGoneLine] = useState('');
  const [someGone, setSomeGone] = useState(false);
  // Shared from here already, when the rest didn't work.
  const [sharedNow, setSharedNow] = useState(new Set<string>());
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();
  /** Shared from somewhere else, says the server. The lists, and what was chosen from them, can be older. */
  const [elsewhere, setElsewhere] = useState(new Set<string>());
  /** One's own that weren't shared by what is known here: the server is asked about them. */
  const unsure = shelf.shared ? books.filter((b) => !b.shared && !sharedNow.has(b.id)) : [];
  const own = unsure.filter((b) => !elsewhere.has(b.id));
  const ready = books.filter((b) => !own.includes(b));
  /** Shared from here, but for those that aren't there any more. */
  const youShared = books.filter((b) => sharedNow.has(b.id) && !elsewhere.has(b.id)).length;
  const othersShared = books.filter((b) => elsewhere.has(b.id)).length;
  // What everyone would see of one's own, listed under each before it can be ticked.
  const look = useQuery({
    queryKey: ['preview', 'setBookSharing', unsure.map((b) => b.id)],
    queryFn: () => lookAtSharing(unsure.map((b) => b.id)),
    enabled: review && !running && unsure.length > 0,
    ...PREVIEW_QUERY,
  });
  const shown = look.data;
  const moved = unsure.filter((b) => {
    const seen = shown?.get(b.id);
    return seen && !!seen.already !== elsewhere.has(b.id);
  });
  if (moved.length) {
    const next = new Set(elsewhere);
    for (const { id } of moved)
      if (shown!.get(id)!.already) next.add(id);
      else next.delete(id);
    setElsewhere(next);
  }
  // A tick counts for what was on screen then. When the book is different it comes off, and stays off, also if the
  // book is changed back.
  const stale = [...ticked]
    .filter(([id, then]) => shown?.has(id) && !sameAsSeen(shown.get(id)!, then))
    .map(([id]) => id);
  if (stale.length) {
    setTicked(new Map([...ticked].filter(([id]) => !stale.includes(id))));
    setTookOff(new Set([...tookOff, ...stale]));
  }
  const unticked = own.some((b) => tookOff.has(b.id) && !ticked.has(b.id));
  const stillTicked = (id: string) => ticked.has(id) && !!shown?.get(id) && !shown.get(id)!.cannot;
  const titleOf = (b: BookSummary) => shown?.get(b.id)?.title ?? b.title;
  /** Those that can be ticked */
  const can = own.filter((b) => shown?.get(b.id) && !shown.get(b.id)!.cannot);
  const chosen = can.filter((b) => stillTicked(b.id));

  async function save(share: BookSummary[]) {
    setRunning(true);
    setError(undefined);
    let ids = [...ready, ...share].map((b) => b.id);
    let lost = '';
    let already: string[] = [];
    try {
      if (share.length) {
        const r = await shareBooks(
          share.map((b) => b.id),
          shown!,
        );
        setSharedNow((before) => new Set([...before, ...r.done]));
        setElsewhere((before) => new Set([...before, ...r.already]));
        already = r.already;
        void queryClient.invalidateQueries({ queryKey: ['study'] });
        // Those that aren't there any more are neither done nor left. They go on no shelf.
        const gone = share
          .map((b) => b.id)
          .filter((id) => !r.done.includes(id) && !r.left.includes(id));
        if (gone.length) {
          lost = `${gone.length === 1 ? 'One book isn’t' : `${gone.length} books aren’t`} in your library any more.`;
          setGoneLine(lost);
          ids = ids.filter((id) => !gone.includes(id));
          onGone?.(gone);
        }
        if (changedSince(r.error)) {
          // Back at the list, which is read again.
          void look.refetch();
          setError(CHANGED_SINCE);
          return;
        }
        if (r.left.length) {
          const why = r.error === undefined ? '' : ` ${errorMessage(r.error)}`;
          setError(
            r.unknown
              ? `Nothing was added to the shelf. ${BOOKS_NOT_KNOWN}`
              : `${plural(r.left.length, 'book')} couldn’t be shared, so nothing was added to the shelf.${why}`,
          );
          return;
        }
      }
      if (!ids.length) {
        say(lost);
        return onClose();
      }
      await putOnShelf(shelf.id, ids);
      const shared = share.filter((b) => ids.includes(b.id) && !already.includes(b.id)).length;
      const also = shared ? ` Everyone here sees ${shared} more.` : '';
      say(`Added ${plural(ids.length, 'book')} to ${shelf.name}.${also}${lost && ` ${lost}`}`);
      onDone();
    } catch (e) {
      const { text, gone, notShared } = await whyNotShelved(e, ids);
      setError(text);
      // One isn't shared any more, and it may be one that was shared a moment ago: all of those are looked at again.
      if (notShared) {
        setSharedNow(new Set());
        setElsewhere(new Set());
        if (shown) void look.refetch();
      }
      if (gone.length) {
        setSomeGone(true);
        onGone?.(gone);
      }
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
  // Shared from here, and not on the shelf yet: that much is done, and the shelf can be tried again.
  const done = (
    <>
      {youShared > 0 && <p>You shared {plural(youShared, 'book')}.</p>}
      {othersShared > 0 && <p>{sharedElsewhere(othersShared)}</p>}
    </>
  );
  const readyIds = ready.map((b) => b.id).join();
  const again = !chosen.length && sharedNow.size > 0 && ready.length > 0;
  const close = () => !running && onClose();
  const tick = (some: BookSummary[]) => {
    const ids = some.map((b) => b.id);
    setTicked((before) => new Map([...before, ...ids.map((id) => [id, shown!.get(id)!] as const)]));
    setTookOff((before) => new Set([...before].filter((id) => !ids.includes(id))));
    // (They have looked again.)
    setError(undefined);
  };
  const untick = (some: BookSummary[]) =>
    setTicked((before) => new Map([...before].filter(([id]) => !some.some((b) => b.id === id))));

  if (review) {
    const all = chosen.length === can.length;
    return (
      <Dialog
        key="review"
        open
        onClose={close}
        title={own.length ? 'Share and add to the shelf?' : `Add to ${shelf.name}?`}
        footer={
          <>
            {/* (Here, where it's in sight however far down the list one is.) */}
            {unticked && (
              <p className="basis-full text-caption text-warning" role="alert">
                Some of those you ticked have changed since, so they’re not ticked any more. Look
                again.
              </p>
            )}
            {error && !(unticked && error === CHANGED_SINCE) && (
              <p
                className={`basis-full text-caption ${error === CHANGED_SINCE ? 'text-warning' : 'text-danger'}`}
                role="alert"
              >
                {error}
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
            <AgreeButton
              className="btn btn-primary"
              disabled={
                running ||
                (!again && (own.length ? !chosen.length || look.isFetching : !ready.length))
              }
              to={[shown, ticked, readyIds]}
              onAgree={() => void save(chosen)}
            >
              {chosen.length
                ? `Share ${chosen.length} and add ${ready.length + chosen.length}`
                : again
                  ? 'Try the shelf again'
                  : own.length
                    ? 'Share and add'
                    : `Add ${plural(ready.length, 'book')}`}
            </AgreeButton>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-body">
          {done}
          {goneLine && <p>{goneLine}</p>}
          {own.length > 0 &&
            sharingWords(
              (chosen.length ? chosen : own).map((b) => ({ title: titleOf(b) })),
              true,
            ).text.map((t) => <p key={t}>{t}</p>)}
          {!own.length ? null : shown ? (
            <>
              <p>Under each book is what everyone will see.</p>
              {can.length > 0 && (
                <AgreeButton
                  className="btn btn-sm self-start"
                  disabled={running || look.isFetching}
                  to={[shown, all]}
                  onAgree={() => (all ? untick : tick)(can)}
                >
                  {all ? 'Untick all' : `Tick all ${can.length}`}
                </AgreeButton>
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
              const on = stillTicked(b.id);
              return (
                <li
                  key={b.id}
                  // Hundreds of rows: only those in view are drawn.
                  style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 64px' }}
                >
                  <AgreeButton
                    role="checkbox"
                    aria-checked={on}
                    className="row !min-h-12 !items-start !rounded-none !bg-transparent !px-6"
                    disabled={running || look.isFetching || !seen || !!seen.cannot}
                    aria-describedby={seen ? `seen-of-${b.id}` : undefined}
                    to={[shown, on]}
                    onAgree={() => (on ? untick : tick)([b])}
                  >
                    <span
                      className={`mt-0.5 flex size-5 flex-none items-center justify-center rounded border-2 ${on ? 'border-primary-fill bg-primary-fill text-on-primary-fill' : 'border-outline'} ${seen && !seen.cannot ? '' : 'opacity-45'}`}
                    >
                      {on && <Check size={14} strokeWidth={3} aria-hidden />}
                    </span>
                    <span className="grow">
                      <span className="break-words">{titleOf(b)}</span>
                    </span>
                  </AgreeButton>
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
            <AgreeButton
              className="btn btn-primary"
              disabled={running}
              to={[readyIds]}
              onAgree={() => void save([])}
              data-autofocus
            >
              {running
                ? 'Adding…'
                : own.length
                  ? `Add the ${ready.length} shared`
                  : `Add ${plural(ready.length, 'book')}`}
            </AgreeButton>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3 text-body">
        {own.length ? (
          <>
            <p>
              {/* (They were chosen earlier, and can be shared by now.) */}
              {own.length === 1 ? 'One of these books ' : `${own.length} of these books `}
              {own.every(says)
                ? own.length === 1
                  ? 'is only yours'
                  : 'are only yours'
                : own.length === 1
                  ? 'wasn’t shared when last checked'
                  : 'weren’t shared when last checked'}
              , and a shared shelf takes only shared books. Nothing is shared unless you choose it.
            </p>
            <ul className="text-text-muted" aria-label="Not shared">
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
        ) : someGone ? null : (
          <p>They are all on this shelf already.</p>
        )}
        {done}
        {goneLine && <p>{goneLine}</p>}
        {failed}
      </div>
    </Dialog>
  );
}
