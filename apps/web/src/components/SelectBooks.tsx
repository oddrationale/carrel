import { memo, useCallback, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Minus, X } from 'lucide-react';
import { matchesBook, type BooksQuery, type BookSummary } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { everyBook } from '../lib/every-book';
import { authorLine } from '../lib/format';
import { Cover } from './Cover';
import { SharedMark } from './BookTile';
import { SharingDialog } from './SharingDialog';
import { EmptyState, PageLoading } from './ui';

function Tick({ on }: { on: boolean | 'mixed' }) {
  return (
    <span
      className={`flex h-6 w-6 flex-none items-center justify-center rounded-md border-2 ${on ? 'border-primary-fill bg-primary-fill text-on-primary-fill' : 'border-outline'}`}
      aria-hidden
    >
      {on === 'mixed' ? (
        <Minus size={16} strokeWidth={3} />
      ) : (
        on && <Check size={16} strokeWidth={3} />
      )}
    </span>
  );
}

const Row = memo(function Row({
  book,
  on,
  toggle,
}: {
  book: BookSummary;
  on: boolean;
  toggle: (id: string) => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      className="row row-tall"
      // Hundreds of rows: only those in view are drawn.
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 72px' }}
      onClick={() => toggle(book.id)}
      data-testid="select-row"
    >
      <Tick on={on} />
      <Cover book={book} variant="thumb" size="sm" className="w-10 flex-none" />
      <span className="grow">
        <span className="truncate text-body">{book.title}</span>
        <span className="flex min-w-0 text-caption text-text-muted">
          <span className="truncate">{authorLine(book.authors)}</span>
          <SharedMark book={book} full />
        </span>
      </span>
    </button>
  );
});

type Show = 'all' | 'private' | 'shared';
const SHOW: [Show, string][] = [
  ['all', 'All'],
  ['private', 'Not shared'],
  ['shared', 'Shared'],
];

/**
 * Choose any number of one's own books, to share them or to stop. The list has all of them, not just a page, so
 * "Select all" means all. What is chosen stays chosen while the search field or the chips narrow the list.
 */
export function SelectBooks({
  among,
  q,
  onClose,
}: {
  /** The author or shelf one came from */
  among: Pick<BooksQuery, 'author' | 'shelf'>;
  q: string;
  onClose: () => void;
}) {
  const query = { ...among, whose: 'mine' as const, sort: 'title' as const };
  const books = useQuery({
    queryKey: qk.books({ ...query, every: true }),
    queryFn: () => everyBook(query),
  });
  const [show, setShow] = useState<Show>('all');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [ask, setAsk] = useState<{ share: boolean; books: BookSummary[] } | null>(null);
  const toggle = useCallback(
    (id: string) =>
      setChosen((was) => {
        const now = new Set(was);
        if (!now.delete(id)) now.add(id);
        return now;
      }),
    [],
  );
  // The library's search also finds what is nearly spelled like this, so those are here too.
  const near = useQuery({
    queryKey: qk.search(q),
    queryFn: () => api.search({ q, limit: 30, transcripts: 'true' }),
    enabled: !!q,
  }).data?.books;
  const found = useMemo(() => {
    const ids = new Set(near?.map((b) => b.id));
    return (books.data ?? []).filter((b) => matchesBook(b, q) || ids.has(b.id));
  }, [books.data, q, near]);
  const listed = found.filter((b) => show === 'all' || (show === 'shared') === !!b.shared);

  if (books.isPending) return <PageLoading />;
  if (books.isError)
    return (
      <EmptyState title="Your books couldn’t be loaded">{errorMessage(books.error)}</EmptyState>
    );
  if (!books.data.length)
    return (
      <EmptyState
        title="None of these books are yours"
        action={
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Go back
          </button>
        }
      >
        You can share the books that you added yourself.
      </EmptyState>
    );

  const picked = books.data.filter((b) => chosen.has(b.id));
  const toShare = picked.filter((b) => !b.shared);
  const toStop = picked.filter((b) => b.shared);
  const here = listed.filter((b) => chosen.has(b.id)).length;
  const every = here > 0 && here === listed.length;
  const narrowed = listed.length < books.data.length;
  const chooseAll = () =>
    setChosen((was) => {
      const now = new Set(was);
      for (const b of listed)
        if (every) now.delete(b.id);
        else now.add(b.id);
      return now;
    });

  return (
    <section aria-labelledby="select-h" className="flex flex-col gap-4" data-testid="select-books">
      <div>
        <h2 id="select-h" className="text-title">
          Select books
        </h2>
        <p className="mt-1 text-caption text-text-muted">
          These are your own books. Search to find some of them; what you’ve selected stays
          selected.
        </p>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Which books">
        {SHOW.map(([value, label]) => (
          <button
            key={value}
            type="button"
            className="chip"
            aria-pressed={show === value}
            onClick={() => setShow(value)}
          >
            {label}
            <span className="tabular text-text-muted">
              {value === 'all'
                ? found.length
                : found.filter((b) => (value === 'shared') === !!b.shared).length}
            </span>
          </button>
        ))}
      </div>
      <div className="-mx-4 flex flex-col">
        {listed.length > 0 ? (
          <button
            type="button"
            role="checkbox"
            aria-checked={every ? true : here > 0 ? 'mixed' : false}
            className="row !rounded-none border-b border-border"
            onClick={chooseAll}
            data-testid="select-all"
          >
            <Tick on={every ? true : here > 0 ? 'mixed' : false} />
            <span className="grow text-body-strong">
              {narrowed ? `Select these ${listed.length}` : `Select all ${listed.length}`}
            </span>
          </button>
        ) : (
          <p className="px-4 py-6 text-body text-text-muted">
            {q ? `None of your books here match “${q}”.` : 'None.'}
          </p>
        )}
        {listed.map((b) => (
          <Row key={b.id} book={b} on={chosen.has(b.id)} toggle={toggle} />
        ))}
      </div>
      <div
        className="sticky bottom-[calc(var(--snack-bottom)-8px)] z-10 flex flex-wrap items-center gap-2 rounded-[18px] border border-border bg-surface py-2 pr-3 pl-1"
        style={{ boxShadow: 'var(--shadow-sheet)' }}
        role="toolbar"
        aria-label="Selected books"
      >
        <button type="button" className="iconbtn" aria-label="Stop selecting" onClick={onClose}>
          <X size={22} />
        </button>
        <p className="mr-auto text-body" role="status" data-testid="selected-count">
          {/* (Both buttons say how many, and on a phone there's no room for more.) */}
          <span className={toShare.length && toStop.length ? 'sr-only sm:not-sr-only' : ''}>
            {picked.length} selected
          </span>
        </p>
        {toStop.length > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setAsk({ share: false, books: toStop })}
          >
            Stop sharing {toStop.length}…
          </button>
        )}
        {(toShare.length > 0 || !toStop.length) && (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!toShare.length}
            onClick={() => setAsk({ share: true, books: toShare })}
          >
            {toShare.length ? `Share ${toShare.length}…` : 'Share…'}
          </button>
        )}
      </div>
      {ask && (
        <SharingDialog
          books={ask.books}
          share={ask.share}
          onClose={() => setAsk(null)}
          onDone={onClose}
        />
      )}
    </section>
  );
}
