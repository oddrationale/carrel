import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { matchesBook, type BookSummary } from '@carrel/shared';
import { qk } from '../lib/api';
import { everyBook } from '../lib/every-book';
import { authorLine } from '../lib/format';
import { Cover } from './Cover';
import { Dialog } from './Dialog';
import { Spinner } from './ui';

/** Pick a book of one's own: nobody can move other people's. */
export function BookPicker({
  onClose,
  title,
  without,
  authors,
  onPick,
}: {
  onClose: () => void;
  title: string;
  /** The book itself */
  without: string;
  /** Their other books come first. */
  authors: { id: string }[];
  onPick: (book: BookSummary) => void;
}) {
  const all = useQuery({
    queryKey: qk.books({ whose: 'mine', every: true }),
    queryFn: () => everyBook({ whose: 'mine' }),
  });
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const by = new Set(authors.map((a) => a.id));
    const found = (all.data ?? []).filter((b) => b.id !== without && matchesBook(b, q));
    const same = found.filter((b) => b.authors.some((a) => by.has(a.id)));
    const rest = same.length ? found.filter((b) => !same.includes(b)) : found;
    return [
      { label: 'By the same author', items: same },
      { label: same.length ? 'Other books' : '', items: rest },
    ].filter((g) => g.items.length);
  }, [all.data, without, authors, q]);

  const row = (b: BookSummary) => (
    <button
      key={b.id}
      type="button"
      className="row !rounded-none !px-6"
      // Hundreds of rows: only those in view are drawn.
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 64px' }}
      onClick={() => onPick(b)}
    >
      <Cover book={b} variant="thumb" size="sm" className="w-9 flex-none" />
      <span className="grow">
        <span className="truncate text-body">{b.title}</span>
        <span className="truncate text-caption text-text-muted">
          {[
            authorLine(b.authors),
            b.hasEbook && b.hasAudiobook
              ? 'Ebook and audiobook'
              : b.hasAudiobook
                ? 'Audiobook'
                : 'Ebook',
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
    </button>
  );

  return (
    <Dialog open onClose={onClose} title={title} closeButton>
      <label className="input !flex items-center gap-2">
        <Search size={20} className="flex-none text-text-muted" />
        <input
          type="search"
          data-autofocus
          className="min-w-0 flex-1 bg-transparent outline-none"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Find a book or author"
          aria-label="Find a book or author"
        />
      </label>
      <div className="-mx-6 mt-3 h-[min(420px,50dvh)] overflow-y-auto" data-testid="book-picker">
        {all.isPending ? (
          <div className="flex justify-center pt-10 text-text-muted">
            <Spinner />
          </div>
        ) : all.isError ? (
          <p className="px-6 pt-4 text-caption text-danger">Can’t load your books.</p>
        ) : !groups.length ? (
          <p className="px-6 pt-4 text-caption text-text-muted">
            {q ? 'No books match.' : 'No other books.'}
          </p>
        ) : (
          groups.map((g) => (
            <div key={g.label}>
              {g.label && <p className="group-label !px-6 !pt-3">{g.label}</p>}
              {g.items.map(row)}
            </div>
          ))
        )}
      </div>
    </Dialog>
  );
}
