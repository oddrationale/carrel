import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Check, CircleAlert, FileUp } from 'lucide-react';
import type { Job } from '@carrel/shared';
import {
  BOOK_FILES,
  clearSending,
  sendAgain,
  sendBooks,
  stopSending,
  useSending,
} from '../lib/upload';
import { isIOS } from '../lib/ios';
import { ProgressBar, Spinner } from './ui';

/** Choosing books on this device (or dropping them on the page), and how sending them goes. */
export function SendBooks({ jobs }: { jobs: Job[] }) {
  const input = useRef<HTMLInputElement>(null);
  const sending = useSending();
  const [others, setOthers] = useState<string[]>([]);
  const busy = sending.some((s) => ['waiting', 'sending', 'adding'].includes(s.state));
  const overJobs = new Set(
    jobs.filter((j) => j.status !== 'queued' && j.status !== 'running').map((j) => j.id),
  );
  const done = sending.some(
    (s) => s.state === 'added' || s.state === 'failed' || (s.jobId && overJobs.has(s.jobId)),
  );
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    };
    // (Without this the browser opens a dropped book instead of adding it.)
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setOthers(sendBooks([...e.dataTransfer!.files]));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);
  return (
    <section aria-label="From this device" className="mt-4 flex flex-col gap-4">
      <p className="text-body">
        Choose EPUBs, PDFs or audiobooks. Your files stay where they are; Carrel keeps a copy.
        <span className="hidden pointer-fine:inline"> You can also drop them on this page.</span>
      </p>
      <p className="text-caption text-text-muted">
        Audiobooks in several files: choose all the files of one book together, one book at a time.
      </p>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        // (iOS greys out what it has no type for, .mobi and .m4b among them.)
        accept={isIOS ? undefined : BOOK_FILES.join(',')}
        onChange={(e) => {
          setOthers(sendBooks([...(e.target.files ?? [])]));
          e.target.value = '';
        }}
        data-testid="book-files"
      />
      <button
        type="button"
        className="btn btn-primary self-start"
        onClick={() => input.current?.click()}
      >
        <FileUp size={20} /> Choose files
      </button>
      {others.length > 0 && (
        <p className="text-caption text-warning" role="alert">
          Not a kind of file Carrel knows: {others.slice(0, 5).join(', ')}
          {others.length > 5 ? ` and ${others.length - 5} more` : ''}.
        </p>
      )}
      {sending.length > 0 && (
        <>
          <ul className="card divide-y divide-border" data-testid="sending" aria-live="polite">
            {sending.map((s) => (
              <SendingRow key={s.id} item={s} job={jobs.find((j) => j.id === s.jobId)} />
            ))}
          </ul>
          <div className="flex gap-2">
            {busy && (
              <button type="button" className="btn btn-sm" onClick={stopSending}>
                Stop
              </button>
            )}
            {done && (
              <button
                type="button"
                className="btn btn-sm btn-text"
                onClick={() => clearSending(overJobs)}
              >
                Clear the list
              </button>
            )}
          </div>
          {busy && (
            <p className="text-caption text-text-muted">
              {isIOS
                ? 'Keep Carrel open until they’re sent. Sending pauses when the screen locks or you open another app, and goes on when you come back.'
                : 'Keep this page open until they’re sent. You can go on using Carrel meanwhile.'}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function SendingRow({
  item: s,
  job,
}: {
  item: ReturnType<typeof useSending>[number];
  job: Job | undefined;
}) {
  const failed = s.state === 'failed' || job?.status === 'failed';
  const added = s.state === 'added' || job?.status === 'done';
  const bookId = s.bookId ?? job?.bookId;
  const text = failed
    ? (s.text ?? job?.error ?? 'It couldn’t be added.')
    : added
      ? (s.text ?? 'Added.')
      : s.state === 'waiting'
        ? 'Waiting'
        : s.state === 'sending'
          ? `${s.offline ? 'Waiting for the connection' : 'Sending'} · ${Math.floor((s.fraction ?? 0) * 100)}%`
          : (s.text ?? 'Adding it to your library…');
  return (
    <li className="flex min-h-[72px] items-center gap-4 px-4 py-3">
      <span className="flex w-6 flex-none justify-center">
        {failed ? (
          <CircleAlert size={20} className="text-warning" />
        ) : added ? (
          <Check size={20} className="text-primary" />
        ) : (
          <Spinner className="!h-4 !w-4 text-text-muted" label="" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-body">{s.name}</p>
        <p className={`text-caption ${failed ? 'text-warning' : 'text-text-muted'}`}>{text}</p>
        {s.state === 'sending' && (
          <ProgressBar className="mt-2" fraction={s.fraction ?? 0} label={`Sending ${s.name}`} />
        )}
      </div>
      {s.again && (
        <button
          type="button"
          className="btn btn-sm btn-text flex-none"
          onClick={() => sendAgain(s.id)}
        >
          Try again
        </button>
      )}
      {added && bookId && (
        <Link to="/books/$bookId" params={{ bookId }} className="btn btn-sm btn-text flex-none">
          Open
        </Link>
      )}
    </li>
  );
}
