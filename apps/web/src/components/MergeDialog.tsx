import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fileLines,
  keptPrivate,
  MERGE_AS,
  mergeWords,
  type BookDetail,
  type MergeAs,
} from '@carrel/shared';
import { audio } from '../audio/engine';
import { api, errorMessage, qk } from '../lib/api';
import { authorLine } from '../lib/format';
import { howSure } from '../lib/how-sure';
import { Cover } from './Cover';
import { Dialog } from './Dialog';
import { useSnack } from './Snackbar';
import { PageLoading } from './ui';
import { useWhoSees } from './WhoSeesDialog';

/** Asks before two books become one: which one stays, what the other is to it, and what changes for who sees them. */
export function MergeDialog({
  fromId,
  intoId,
  as: first,
  onMerged,
  onClose,
}: {
  fromId: string;
  intoId: string;
  as: MergeAs;
  onMerged: () => unknown;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const say = useSnack();
  const whoSees = useWhoSees();
  const [as, setAs] = useState(first);
  const content = useRef<HTMLDivElement>(null);
  const merge = useMutation({
    // (Without a connection it fails now, and isn't sent later.)
    networkMode: 'always',
    mutationFn: (_both: [into: BookDetail, from: BookDetail]) =>
      howSure.change([intoId, fromId], () => api.moveIntoBook(intoId, { bookIds: [fromId], as })),
    onSuccess: async (now, [into, from]) => {
      if (audio.getSnapshot().book?.id === fromId) audio.close();
      await onMerged();
      qc.removeQueries({ queryKey: qk.book(fromId) });
      const files = keptPrivate(from, now).map((e) => ({ type: 'file' as const, id: e.id }));
      say(
        `Merged into “${into.title}”.`,
        files.length ? 'Share' : undefined,
        () => void whoSees(now, files, 'show'),
      );
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.needs });
      void qc.invalidateQueries({ queryKey: ['library'] });
    },
  });
  // (As they are now, not as they were last seen, and again when the library changes.)
  const both = useQuery({
    queryKey: ['library', 'merge', fromId, intoId],
    queryFn: () => Promise.all([api.book(intoId), api.book(fromId)]),
    // (Once they are merged, one of them is gone.)
    enabled: !merge.isPending && !merge.isSuccess,
    retry: false,
    gcTime: 0,
  });
  const [into, from] = both.data ?? [];
  const words = into && from && mergeWords(from, into, as);
  const lines = into && from && fileLines([...into.editions, ...from.editions]);
  return (
    <Dialog
      open
      title="Merge these books?"
      // (Closing it doesn't stop a merge that has been sent.)
      onClose={() => !merge.isPending && onClose()}
    >
      {/* (Tab goes from here to the choice, and to the buttons after it.) */}
      <div ref={content} tabIndex={-1} data-autofocus className="outline-none">
        {both.isError ? (
          <p className="text-body" role="alert">
            Can’t load the books. {errorMessage(both.error)}
          </p>
        ) : words && lines ? (
          <div className="flex flex-col gap-4 text-body">
            <Side book={into} files={lines.slice(0, into.editions.length)} what={words.into} />
            <Side book={from} files={lines.slice(into.editions.length)} what={words.from} />
            <fieldset>
              <legend>The second book is:</legend>
              {MERGE_AS.map((m) => (
                <label key={m.as} className="flex min-h-14 cursor-pointer items-start gap-3 py-2">
                  <input
                    type="radio"
                    name="merge-as"
                    className="mt-1 h-5 w-5 flex-none accent-[var(--color-primary)]"
                    checked={as === m.as}
                    disabled={merge.isPending}
                    onChange={() => setAs(m.as)}
                  />
                  <span>
                    <span className="block">{m.label}</span>
                    <span className="block text-caption text-text-muted">{m.hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {words.text.map((t) => (
              <p key={t}>{t}</p>
            ))}
            {merge.error && (
              <p className="text-warning" role="alert">
                {errorMessage(merge.error)}
              </p>
            )}
          </div>
        ) : (
          <PageLoading />
        )}
      </div>
      {/* At the end of what it says, so that nobody merges without coming past the choice. */}
      <div className="dialog-foot px-0 pb-2">
        <button type="button" className="btn" onClick={onClose} disabled={merge.isPending}>
          Cancel
        </button>
        {both.isError ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              content.current?.focus();
              void both.refetch();
            }}
            disabled={both.isFetching}
          >
            Try again
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => both.data && merge.mutate(both.data)}
            disabled={!into || both.isFetching || merge.isPending}
          >
            Merge
          </button>
        )}
      </div>
    </Dialog>
  );
}

function Side({ book, files, what }: { book: BookDetail; files: string[]; what: string }) {
  return (
    <section className="flex gap-4" aria-label={book.title}>
      <Cover book={book} variant="thumb" size="sm" className="w-14 flex-none" />
      <div className="min-w-0 break-words">
        <p className="font-medium">{book.title}</p>
        <p className="text-caption text-text-muted">{authorLine(book.authors)}</p>
        <ul className="text-caption text-text-muted" aria-label="Files">
          {files.map((line, i) => (
            <li key={book.editions[i]!.id}>{line}</li>
          ))}
        </ul>
        <p className="mt-1">{what}</p>
      </div>
    </section>
  );
}
