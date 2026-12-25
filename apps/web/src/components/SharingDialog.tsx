import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BOOKS_NOT_KNOWN, forShelf, newlyShared, notAdded, type BooksShared } from '@carrel/client';
import { sharingWords } from '@carrel/shared';
import { errorMessage, queryClient } from '../lib/api';
import { plural } from '../lib/format';
import {
  CHANGED_SINCE,
  changedSince,
  LOOK_AGAIN,
  lookAtSharing,
  PREVIEW_QUERY,
  shareBooks,
  useReadDifferently,
  type SharingBook,
} from '../lib/share-preview';
import { AgreeButton } from './AgreeButton';
import { Dialog } from './Dialog';
import { EveryoneWillSee } from './SharingPreview';
import { useSnack } from './Snackbar';
import { ProgressBar, Spinner } from './ui';

type Book = { id: string; title: string };

export interface AskSharing {
  books: Book[];
  share: boolean;
  note?: string;
  /** They are shared to go on this shelf. `ready`: how many others go with them, which are shared already. */
  shelf?: { name: string; ready: number; add: (ids: string[], shared: number) => void };
}

/**
 * Says what sharing one's books means, or stopping, before it happens; before sharing, it lists what everyone will see.
 * Then it does that, however many they are, and says how it went.
 */
export function SharingDialog({
  books,
  share,
  onClose,
  onDone,
  note,
  shelf,
  onChanged,
}: AskSharing & {
  onChanged?: (ids: string[]) => void;
  onClose: () => void;
  /** All of them are done. */
  onDone?: () => void;
}) {
  const say = useSnack();
  // (The library behind this is read again while it goes on.)
  const [all] = useState(books);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<string[]>([]);
  /** How many of them weren't shared before */
  const [fresh, setFresh] = useState(0);
  const [now, setNow] = useState(0);
  const [result, setResult] = useState<BooksShared | null>(null);
  const [problem, setProblem] = useState<string>();
  /** What was on screen when the person said yes: only that is shared. */
  const agreed = useRef(new Map<string, SharingBook>());
  const stop = useRef(false);
  const [stopping, setStopping] = useState(false);
  useEffect(() => () => void (stop.current = true), []);
  // Sharing: what others would see of those still to be done, as the server has it now.
  const todo = all.filter((b) => !done.includes(b.id)).map((b) => b.id);
  const look = useQuery({
    queryKey: ['preview', 'setBookSharing', todo],
    queryFn: () => lookAtSharing(todo),
    enabled: share && !running,
    ...PREVIEW_QUERY,
  });
  const shown = look.data;
  const [differs, seenDiffers] = useReadDifferently(shown);
  /** By the title it has now, which may not be the one it had when this was opened. */
  const titled = (some: Book[]) =>
    some.map((b) => ({
      ...b,
      title: (shown?.get(b.id) ?? agreed.current.get(b.id))?.title ?? b.title,
    }));
  const seen = shown && todo.flatMap((id) => shown.get(id) ?? []);
  const { toShare, already } = forShelf(todo, shown ?? agreed.current);
  /** Those that will be sent: all of them, but for what the server says can't be shared. */
  const sent = !share
    ? all
    : all.filter((b) =>
        shelf ? toShare.includes(b.id) : seen?.some((s) => s.id === b.id && !s.cannot),
      );
  const nothing = share && !!seen && !sent.length;
  /** On a shelf: how many can go on it as it is now */
  const ready = (shelf?.ready ?? 0) + done.length + already.length;
  const words = sharingWords(titled(share && sent.length ? sent : all), share, shelf?.name);
  const total = running || result ? done.length + (result?.left.length ?? sent.length) : all.length;

  const gone = `${total === 1 ? 'This book is' : 'These books are'} no longer in your library.`;

  const run = async (ids: string[]) => {
    stop.current = false;
    setStopping(false);
    setRunning(true);
    setNow(done.length);
    const r = await shareBooks(ids, share ? agreed.current : undefined, {
      onProgress: (n) => setNow(done.length + n),
      stopped: () => stop.current,
    });
    const every = [...done, ...r.done];
    const shared = fresh + newlyShared(r);
    setRunning(false);
    setDone(every);
    setFresh(shared);
    // It's something else by now: the list is read again and shown, before anything more.
    const changed = changedSince(r.error);
    setResult(changed ? null : r);
    setProblem(changed ? CHANGED_SINCE : undefined);
    if (changed) void look.refetch();
    if (r.done.length) onChanged?.(r.done);
    void queryClient.invalidateQueries({ queryKey: ['library'] });
    void queryClient.invalidateQueries({ queryKey: ['study'] });
    if (r.left.length) return;
    const did = titled(all.filter((b) => every.includes(b.id)));
    onClose();
    if (shelf && shelf.ready + every.length + already.length)
      return shelf.add([...every, ...already], shared);
    if (did.length) say(sharingWords(did, share).done);
    else say(gone);
    onDone?.();
  };

  const cancel = () => {
    onClose();
    if (shelf && fresh) say(notAdded(fresh, shelf.name));
  };

  if (running && total > 1)
    return (
      <Dialog
        open
        onClose={() => {}}
        title={`${words.doing}…`}
        footer={
          <>
            <span className="flex-1" />
            <button
              type="button"
              className="btn"
              disabled={stopping}
              onClick={() => {
                stop.current = true;
                setStopping(true);
              }}
            >
              Stop
            </button>
          </>
        }
      >
        <p className="mb-3 text-body" role="status" data-testid="sharing-progress">
          {now} of {plural(total, 'book')}
        </p>
        <ProgressBar fraction={now / total} label={words.doing} />
      </Dialog>
    );

  const failed = result?.error !== undefined && (
    <p className="text-danger" role="alert">
      {result.unknown ? BOOKS_NOT_KNOWN : errorMessage(result.error)}
    </p>
  );

  if (result?.left.length && total > 1) {
    const left = titled(all.filter((b) => result.left.includes(b.id)));
    const what = share ? 'shared' : 'private';
    return (
      <Dialog
        open
        onClose={cancel}
        title={
          result.unknown
            ? `Some books may not be ${what}`
            : `${done.length} of ${plural(total, 'book')} ${done.length === 1 ? 'is' : 'are'} ${what}`
        }
        footer={
          <>
            <span className="flex-1" />
            <button type="button" className="btn" onClick={cancel}>
              Close
            </button>
            <AgreeButton
              className="btn btn-primary"
              to={[result]}
              onAgree={() => void run(result.left)}
              data-autofocus
            >
              Try again
            </AgreeButton>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-body" data-testid="sharing-result">
          {failed}
          <p>{result.unknown ? 'Check these:' : 'Not changed:'}</p>
          <ul className="text-text-muted">
            {left.slice(0, 5).map((b) => (
              <li key={b.id} className="truncate">
                {b.title}
              </li>
            ))}
            {left.length > 5 && <li>and {left.length - 5} more</li>}
          </ul>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={() => !running && cancel()}
      title={nothing ? 'Nothing to share' : words.title}
      footer={
        <>
          {/* (Here, where it's in sight however far down the list one is.) */}
          {(problem || differs) && (
            <p className="basis-full text-caption text-warning" role="alert">
              {problem ?? LOOK_AGAIN}
            </p>
          )}
          <span className="flex-1" />
          <button
            type="button"
            className="btn"
            onClick={cancel}
            disabled={running}
            // (Sharing: the other button waits for the list.)
            data-autofocus={share || undefined}
          >
            {nothing ? 'Close' : 'Cancel'}
          </button>
          {shelf && ready > 0 && (
            <button
              type="button"
              className="btn"
              disabled={running}
              onClick={() => {
                onClose();
                shelf.add([...done, ...already], fresh);
              }}
            >
              Add {ready} shared
            </button>
          )}
          {!nothing && (
            <AgreeButton
              className="btn btn-primary"
              to={[shown]}
              onAgree={() => {
                if (shown) agreed.current = shown;
                seenDiffers();
                setProblem(undefined);
                void run(sent.map((b) => b.id));
              }}
              disabled={running || (share && (!seen || look.isFetching))}
              data-testid="sharing-yes"
              data-autofocus={!share || undefined}
            >
              {words.button}
            </AgreeButton>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3 text-body">
        {note && <p>{note}</p>}
        {!nothing && words.text.map((t) => <p key={t}>{t}</p>)}
        {share &&
          (!seen ? (
            look.isError ? (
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
                <Spinner className="!h-4 !w-4" label="" /> Loading…
              </p>
            )
          ) : !seen.length ? (
            <p>{gone}</p>
          ) : seen.every((b) => b.already) ? (
            <p>Already shared.</p>
          ) : (
            <EveryoneWillSee books={seen} />
          ))}
        {failed}
      </div>
    </Dialog>
  );
}
