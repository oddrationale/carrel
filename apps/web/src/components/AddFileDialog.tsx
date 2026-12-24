import { useEffect, useRef, useState } from 'react';
import { changeWhoSees } from '@carrel/client';
import type { BookDetail } from '@carrel/shared';
import { addFile, type Added } from '../lib/add-file';
import { api, ApiError, errorMessage, queryClient } from '../lib/api';
import { howSure } from '../lib/how-sure';
import { bytes } from '../lib/format';
import { isIOS } from '../lib/ios';
import { sendFile } from '../lib/send-file';
import { useShareChoice } from '../lib/share-choice';
import { BOOK_FILES, booksOf } from '../lib/upload';
import { Dialog } from './Dialog';
import { useSnack } from './Snackbar';
import { ProgressBar, Spinner } from './ui';

/** Send a file from this device to a book one sees: another format of it, or a narration. */
export function AddFileDialog({ book, onClose }: { book: BookDetail; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const sending = useRef<AbortController | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  // (Kept with the book it was made for, and dropped when other files are chosen.)
  const tick = useShareChoice();
  const share = tick.isFor([], book.id);
  const [fraction, setFraction] = useState<number | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const say = useSnack();
  const busy = fraction !== null;
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      sending.current?.abort();
    };
  }, []);

  const choose = (chosen: File[]) => {
    if (!chosen.length) return;
    const { books, others } = booksOf(chosen);
    // (A tick made for other files isn't for these.)
    if (files.length) tick.clear();
    setFiles([]);
    if (others.length) return setError(`Not a kind of file Carrel knows: ${others[0].name}.`);
    if (books.length > 1)
      return setError('Choose one ebook, or the files of one audiobook, at a time.');
    setError(null);
    setFiles(books[0].files);
  };

  const ownShare = !book.sharedBy && !!book.shared && share;
  const add = async () => {
    setError(null);
    setWaiting(false);
    setFraction(0);
    const total = files.reduce((n, f) => n + f.size, 0) || 1;
    let before = 0;
    let done: Added;
    const stop = new AbortController();
    sending.current = stop;
    try {
      done = await addFile(files, {
        share: !!book.sharedBy && share,
        send: async (f) => {
          const upload = await sendFile(
            f,
            (sent) => {
              setFraction(Math.min(1, (before + sent.bytes) / total));
              setWaiting(sent.waiting);
            },
            stop.signal,
          );
          before += f.size;
          if (before >= total) setFraction(1);
          return upload;
        },
        // (On one's own shared book it's said with the file; on someone else's, it is shared after.)
        addEdition: (uploads) =>
          api.addEdition(book.id, { files: uploads, ...(ownShare ? { share: true } : {}) }),
        shareEdition: (id) =>
          howSure.change([book.id], () => changeWhoSees(api, { type: 'file', id }, 'share')),
        removeEdition: (id) => api.removeEdition(id),
        cancelled: () => closed.current,
      });
    } catch (e) {
      setFraction(null);
      return setError(
        e instanceof ApiError && e.code === 'duplicate'
          ? 'This book has that file already.'
          : errorMessage(e),
      );
    }
    void queryClient.invalidateQueries({ queryKey: ['library'] });
    if (done.state === 'cancelled') return;
    if (done.state === 'left')
      return say('The file was added before you cancelled. You can remove it from its ⋯ menu.');
    onClose();
    say(
      done.notShared === 'refused'
        ? 'Added, but it couldn’t be shared. Only you see it.'
        : done.notShared
          ? 'Added, but it isn’t known whether it was shared. The book’s page says it once there is an answer.'
          : done.shared || ownShare
            ? 'Added. Everyone here sees it.'
            : book.sharedBy || book.shared
              ? 'Added. Only you see it.'
              : 'Added.',
    );
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Add a file"
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!files.length || busy}
            onClick={() => void add()}
            data-testid="add-file-yes"
          >
            {busy && <Spinner className="!h-4 !w-4" label="" />} Add
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-body">
          Another format of “{book.title}”, or a recording of it: an EPUB, a PDF or an audiobook.
        </p>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          // (iOS greys out what it has no type for, .mobi and .m4b among them.)
          accept={isIOS ? undefined : BOOK_FILES.join(',')}
          onChange={(e) => {
            choose([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
          data-testid="edition-files"
        />
        {files.length > 0 ? (
          <div className="flex items-center gap-3 rounded-[12px] bg-surface-2 px-4 py-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body">{files[0].name}</span>
              <span className="block text-caption text-text-muted">
                {files.length > 1 && `and ${files.length - 1} more · `}
                {bytes(files.reduce((n, f) => n + f.size, 0))}
              </span>
            </span>
            {!busy && (
              <button
                type="button"
                className="btn btn-sm btn-text"
                onClick={() => input.current?.click()}
              >
                Change
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            className="btn self-start"
            onClick={() => input.current?.click()}
            data-autofocus
          >
            Choose files
          </button>
        )}
        {(book.sharedBy || book.shared) && (
          <label className="flex cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              className="mt-1.5"
              checked={share}
              disabled={busy}
              onChange={(e) => tick.set(e.target.checked, [], book.id)}
            />
            <span>
              <span className="block text-body">Share it with everyone here</span>
              <span className="block text-caption text-text-muted">
                Otherwise only you see it. You can change this later.
              </span>
            </span>
          </label>
        )}
        {busy && (
          <div>
            <ProgressBar fraction={fraction} label="Sending" />
            <p className="mt-2 text-caption text-text-muted" role="status">
              {waiting
                ? 'Waiting for the connection. It goes on by itself.'
                : fraction < 1
                  ? 'Sending. Keep this page open.'
                  : 'Adding it. This can take a moment.'}
            </p>
          </div>
        )}
        {error && (
          <p className="text-caption text-danger" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
