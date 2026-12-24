import { useEffect, useRef, useState } from 'react';
import { shareMany, sharingWords, type ManyShared } from '@carrel/shared';
import { api, ApiError, errorMessage, queryClient } from '../lib/api';
import { plural } from '../lib/format';
import { Dialog } from './Dialog';
import { useSnack } from './Snackbar';
import { ProgressBar } from './ui';

type Book = { id: string; title: string };

/**
 * Says what sharing one's books means, or stopping, before it happens. Then it does that, however many they are, and
 * says how it went.
 */
export function SharingDialog({
  books,
  share,
  onClose,
  onDone,
  note,
  onChanged,
}: {
  books: Book[];
  share: boolean;
  note?: string;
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
  const [now, setNow] = useState(0);
  const [result, setResult] = useState<ManyShared | null>(null);
  const stop = useRef(false);
  const [stopping, setStopping] = useState(false);
  useEffect(() => () => void (stop.current = true), []);
  const words = sharingWords(all, share);
  const total = all.length;

  const run = async (ids: string[]) => {
    stop.current = false;
    setStopping(false);
    setRunning(true);
    setNow(done.length);
    const r = await shareMany(ids, {
      send: (some) => api.shareBooks(some, share),
      isGone: (e) => e instanceof ApiError && (e.status === 404 || e.status === 403),
      onProgress: (n) => setNow(done.length + n),
      stopped: () => stop.current,
    });
    const every = [...done, ...r.done];
    setRunning(false);
    setDone(every);
    setResult(r);
    if (r.done.length) onChanged?.(r.done);
    void queryClient.invalidateQueries({ queryKey: ['library'] });
    void queryClient.invalidateQueries({ queryKey: ['study'] });
    if (r.left.length) return;
    const did = all.filter((b) => every.includes(b.id));
    onClose();
    if (did.length) say(sharingWords(did, share).done);
    else say(total === 1 ? 'That book isn’t in your library any more.' : 'Those books are gone.');
    onDone?.();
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
              Stop here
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

  if (result?.left.length && total > 1) {
    const left = all.filter((b) => result.left.includes(b.id));
    const what = share ? 'shared' : 'private again';
    return (
      <Dialog
        open
        onClose={onClose}
        title={`${done.length} of ${plural(total, 'book')} ${done.length === 1 ? 'is' : 'are'} ${what}`}
        footer={
          <>
            <span className="flex-1" />
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void run(result.left)}
              data-autofocus
            >
              {share ? 'Share the rest' : 'Go on with the rest'}
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-body" data-testid="sharing-result">
          {result.error !== undefined && (
            <p className="text-danger" role="alert">
              {errorMessage(result.error)}
            </p>
          )}
          <p>{left.length === 1 ? 'This one is as it was:' : 'These are as they were:'}</p>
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
      onClose={() => !running && onClose()}
      title={words.title}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose} disabled={running}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void run(all.map((b) => b.id))}
            disabled={running}
            data-testid="sharing-yes"
            data-autofocus
          >
            {words.button}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-body">
        {note && <p>{note}</p>}
        {words.text.map((t) => (
          <p key={t}>{t}</p>
        ))}
        {result?.error !== undefined && (
          <p className="text-danger" role="alert">
            {errorMessage(result.error)}
          </p>
        )}
      </div>
    </Dialog>
  );
}
