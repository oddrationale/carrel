import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BOOK_FILES, createFileAdder, type AddFileOptions } from '@carrel/client';
import type { BookDetail } from '@carrel/shared';
import { api, queryClient } from '../lib/api';
import { howSure } from '../lib/how-sure';
import { bytes } from '../lib/format';
import { isIOS } from '../lib/ios';
import { sendFile } from '../lib/send-file';
import { Dialog } from './Dialog';
import { useSnack } from './Snackbar';
import { ProgressBar, Spinner } from './ui';

/** Send a file from this device to a book one sees: another format of it, or a narration. */
export function AddFileDialog({ book, onClose }: { book: BookDetail; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const say = useSnack();
  const latest = useRef<AddFileOptions<File>>(null!);
  useEffect(() => {
    latest.current = {
      book,
      client: api,
      send: sendFile,
      change: howSure.change,
      say,
      changed: () => void queryClient.invalidateQueries({ queryKey: ['library'] }),
      close: onClose,
    };
  });
  const [adder] = useState(() => createFileAdder(() => latest.current));
  const { files, share, fraction, offline, problem } = useSyncExternalStore(
    adder.subscribe,
    adder.state,
  );
  useEffect(() => adder.cancel, [adder]);
  const busy = fraction !== undefined;

  return (
    <Dialog
      open
      onClose={onClose}
      title="Add file"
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
            onClick={() => void adder.add()}
            data-testid="add-file-yes"
          >
            {busy && <Spinner className="!h-4 !w-4" label="" />} Add
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-body">Choose an EPUB, PDF or audiobook of “{book.title}”.</p>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          // (iOS greys out what it has no type for, .mobi and .m4b among them.)
          accept={isIOS ? undefined : BOOK_FILES.join(',')}
          onChange={(e) => {
            adder.choose([...(e.target.files ?? [])]);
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
              onChange={(e) => adder.share(e.target.checked)}
            />
            <span className="text-body">Share with everyone</span>
          </label>
        )}
        {busy && (
          <div>
            <ProgressBar fraction={fraction} label="Uploading" />
            <p className="mt-2 text-caption text-text-muted" role="status">
              {offline
                ? 'Waiting for connection…'
                : fraction < 1
                  ? 'Uploading. Keep this tab open.'
                  : 'Adding…'}
            </p>
          </div>
        )}
        {problem && (
          <p className="text-caption text-danger" role="alert">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}
