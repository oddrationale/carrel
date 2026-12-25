import { useEffect, useRef } from 'react';
import { Link } from '@tanstack/react-router';
import { Check, CircleAlert, FileUp } from 'lucide-react';
import { BOOK_FILES, sendingText, type Sending } from '@carrel/client';
import { sender, useSending } from '../lib/upload';
import { isIOS } from '../lib/ios';
import { ProgressBar, Spinner } from './ui';

const send = (files: File[]) => {
  sender.choose(files);
  sender.start();
};

/** Choosing books on this device (or dropping them on the page), and how sending them goes. */
export function SendBooks() {
  const input = useRef<HTMLInputElement>(null);
  const sending = useSending();
  const busy = sender.busy();
  const done = sending.some((s) => s.state === 'added' || s.state === 'failed');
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
      send([...e.dataTransfer!.files]);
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
        Choose EPUBs, PDFs or audiobooks
        <span className="hidden pointer-fine:inline">, or drop them on this page</span>.
      </p>
      <p className="text-caption text-text-muted">
        If an audiobook has several files, choose them all together. Add one such book at a time.
      </p>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        // (iOS greys out what it has no type for, .mobi and .m4b among them.)
        accept={isIOS ? undefined : BOOK_FILES.join(',')}
        onChange={(e) => {
          send([...(e.target.files ?? [])]);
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
      {sending.length > 0 && (
        <>
          <ul className="card divide-y divide-border" data-testid="sending" aria-live="polite">
            {sending.map((s) => (
              <SendingRow key={s.id} item={s} />
            ))}
          </ul>
          <div className="flex gap-2">
            {busy && (
              <button type="button" className="btn btn-sm" onClick={sender.stop}>
                Stop
              </button>
            )}
            {done && (
              <button type="button" className="btn btn-sm btn-text" onClick={sender.clear}>
                Clear list
              </button>
            )}
          </div>
          {busy && (
            <p className="text-caption text-text-muted">
              {isIOS
                ? 'Keep Carrel open. Uploads pause when you leave the app or lock the screen.'
                : 'Keep this tab open until the upload is done.'}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function SendingRow({ item: s }: { item: Sending<File> }) {
  const failed = s.state === 'failed';
  const added = s.state === 'added';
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
        <p className={`text-caption ${failed ? 'text-warning' : 'text-text-muted'}`}>
          {sendingText(s)}
        </p>
        {s.state === 'sending' && (
          <ProgressBar className="mt-2" fraction={s.fraction ?? 0} label={`Uploading ${s.name}`} />
        )}
      </div>
      {s.again && (
        <button
          type="button"
          className="btn btn-sm btn-text flex-none"
          onClick={() => sender.again(s.id)}
        >
          Try again
        </button>
      )}
      {added && s.bookId && (
        <Link
          to="/books/$bookId"
          params={{ bookId: s.bookId }}
          className="btn btn-sm btn-text flex-none"
        >
          Open
        </Link>
      )}
    </li>
  );
}
