import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, File, TriangleAlert } from 'lucide-react';
import { copyWords, type NeedsLook } from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { audio } from '../audio/engine';
import { Cover } from '../components/Cover';
import { MergeDialog } from '../components/MergeDialog';
import {
  removalError,
  removalPreview,
  RemoveEditionDialog,
} from '../components/RemoveEditionDialog';
import { useSnack } from '../components/Snackbar';
import { PageLoading } from '../components/ui';

/** Settings → Needs attention: books Carrel is unsure about, each with what can be done. */
export function AttentionPage() {
  const needs = useQuery({ queryKey: qk.needs, queryFn: api.needsALook });
  if (needs.isPending) return <PageLoading />;
  return (
    <div className="mx-auto flex max-w-[880px] flex-col gap-2">
      <div className="-mx-2 -mt-2 flex items-center lg:-mt-4">
        <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
          <ChevronLeft size={24} />
        </Link>
      </div>
      <h1 className="text-display">Needs attention</h1>
      {needs.isError ? (
        <p className="mt-4 text-body">{errorMessage(needs.error)}</p>
      ) : needs.data.items.length ? (
        <div className="card mt-4 divide-y divide-border">
          {needs.data.items.map((n) => (
            <NeedsLookRow key={n.id} item={n} />
          ))}
        </div>
      ) : (
        <p className="mt-4 text-body">Nothing needs attention.</p>
      )}
    </div>
  );
}

function NeedsLookRow({ item }: { item: NeedsLook }) {
  const qc = useQueryClient();
  const say = useSnack();
  const book = useQuery({
    queryKey: qk.book(item.bookId ?? ''),
    queryFn: () => api.book(item.bookId!),
    enabled: !!item.bookId,
    retry: false,
    staleTime: 60_000,
  });
  const [asking, setAsking] = useState<'merge' | 'remove' | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.needs });
    void qc.invalidateQueries({ queryKey: ['library'] });
  };
  /** Someone or something else was here first: an agent, another device. */
  const dealtWith = () => {
    setAsking(null);
    say('Already resolved.');
    refresh();
  };
  const isGone = (e: unknown) =>
    e instanceof ApiError && (e.code === 'settled' || e.status === 404);
  const dismiss = useMutation({
    mutationFn: () => api.resolveNeedsALook(item.id, 'dismiss'),
    onSuccess: () => (refresh(), say('Dismissed.')),
    onError: (e) => {
      if (isGone(e)) return dealtWith();
      say(e instanceof ApiError ? errorMessage(e) : 'Something went wrong. Try again.');
      refresh();
    },
  });
  // The copy itself is removed, with the mark of what was agreed to: it doesn't go if anything is different by
  // then, such as the other copy. Its row here goes with it.
  const removeCopy = useMutation({
    mutationFn: (mark: string) => api.removeEdition(item.editionId!, mark),
    onSuccess: () => {
      setAsking(null);
      if (audio.getSnapshot().editionId === item.editionId) audio.close();
      refresh();
      say('Deleted the copy.');
    },
    onError: (e) => {
      if (isGone(e)) return dealtWith();
      // The question stays open, so it is asked again as things are.
      void qc.invalidateQueries({ queryKey: ['preview'] });
      refresh();
    },
  });
  const removes = item.action === 'merge' && item.kind === 'duplicate';
  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:flex-nowrap"
      data-testid="needs-row"
    >
      {book.data ? (
        <Cover book={book.data} variant="thumb" size="sm" className="w-10" />
      ) : (
        <span className="flex h-[60px] w-10 flex-none items-center justify-center rounded-[4px] border border-border bg-surface-2 text-text-muted">
          <File size={18} strokeWidth={1.75} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-body sm:truncate" title={item.title}>
          {item.title}
        </p>
        <p className="flex items-center gap-1.5 text-caption text-warning">
          <TriangleAlert size={15} className="flex-none" /> {item.reason}
        </p>
        <p className="text-caption text-text-muted sm:truncate">
          {item.caption ?? `From ${item.sourceLabel}`}
        </p>
      </div>
      {/* On a phone the buttons have a line of their own, under the explanation. */}
      <div className="flex flex-wrap gap-1 max-sm:w-full max-sm:pl-14">
        {item.action === 'merge' && !removes && (
          <button type="button" className="btn btn-sm btn-text" onClick={() => setAsking('merge')}>
            Merge…
          </button>
        )}
        {removes &&
          (item.editionId ? (
            <button
              type="button"
              className="btn btn-sm btn-text"
              onClick={() => setAsking('remove')}
              disabled={removeCopy.isPending}
            >
              Delete this copy…
            </button>
          ) : (
            // Without knowing which copy would go, the book is the place to choose.
            item.bookId && (
              <Link
                to="/books/$bookId"
                params={{ bookId: item.bookId }}
                className="btn btn-sm btn-text"
              >
                Open book
              </Link>
            )
          ))}
        <button
          type="button"
          className="btn btn-sm btn-text !text-text-muted"
          onClick={() => dismiss.mutate()}
          disabled={dismiss.isPending}
        >
          Dismiss
        </button>
      </div>
      {asking === 'merge' && item.bookId && item.candidateBookId && (
        <MergeDialog
          fromId={item.bookId}
          intoId={item.candidateBookId}
          as="full"
          onMerged={() => setAsking(null)}
          onClose={() => setAsking(null)}
        />
      )}
      {asking === 'remove' && item.bookId && item.editionId && (
        <RemoveCopyDialog
          bookId={item.bookId}
          editionId={item.editionId}
          busy={removeCopy.isPending}
          problem={removeCopy.error ? removalError(removeCopy.error) : undefined}
          onRemove={(mark) => removeCopy.mutate(mark)}
          onClose={() => {
            removeCopy.reset();
            setAsking(null);
          }}
        />
      )}
    </div>
  );
}

/** Asks before the second copy of a file is deleted, naming it and the one that stays. */
function RemoveCopyDialog({
  bookId,
  editionId,
  busy,
  problem,
  onRemove,
  onClose,
}: {
  bookId: string;
  editionId: string;
  busy: boolean;
  problem: string | undefined;
  onRemove: (mark: string) => void;
  onClose: () => void;
}) {
  const preview = useQuery(removalPreview(editionId));
  // Read after the question, so that whatever changes from here on changes the mark too, and the server says so.
  const book = useQuery({
    queryKey: [...qk.book(bookId), 'copies', preview.data?.mark],
    queryFn: () => api.book(bookId),
    enabled: !!preview.data,
    retry: false,
    gcTime: 0,
  });
  const copies = book.data && copyWords(book.data, editionId);
  const gone = preview.error instanceof ApiError && preview.error.status === 404;
  return (
    <RemoveEditionDialog
      editionId={editionId}
      title="Permanently delete this copy?"
      unavailable={
        gone
          ? 'This copy is no longer in this book.'
          : copies && 'unavailable' in copies
            ? copies.unavailable
            : book.isError
              ? `Can’t load the book. ${errorMessage(book.error)}`
              : undefined
      }
      busy={busy || !book.data || book.isFetching}
      problem={problem}
      onRemove={onRemove}
      onClose={onClose}
    >
      {copies && 'lines' in copies && (
        <div className="flex flex-col gap-1 break-words">
          {copies.lines.map((line, i) => (
            <p key={line} className={i ? 'text-body font-medium' : 'text-body'}>
              {line}
            </p>
          ))}
        </div>
      )}
    </RemoveEditionDialog>
  );
}
