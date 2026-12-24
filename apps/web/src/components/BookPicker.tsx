import { useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Search } from 'lucide-react';
import { matchesBook, type BookSummary } from '@carrel/shared';
import { qk } from '../lib/api';
import { everyBook } from '../lib/every-book';
import { authorLine, plural } from '../lib/format';
import { Cover } from './Cover';
import { Dialog } from './Dialog';
import { Spinner } from './ui';

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  /** What to say above the list, also about what is picked */
  note?: ReactNode | ((picked: BookSummary[]) => ReactNode);
  /** Books that can't be picked: the book itself, or those already there. */
  without: string[];
  /** Only one's own: nobody can move other people's. */
  own?: boolean;
  /** Their other books come first. */
  authors?: { id: string }[];
  busy?: boolean;
}
type Pick = Props & {
  /** Pick several and add them together, or press one. */
  multiple: boolean;
  onPick: (books: BookSummary[]) => void;
  /** The picked books changed, when several can be: a choice made about them was for those. */
  onPickedChange?: () => void;
};

/** Pick books from the library. */
export function BookPicker(props: Pick) {
  return props.open ? <Picker {...props} /> : null;
}

function Picker(props: Pick) {
  const { onClose, title, note, without, own, authors, busy, multiple, onPick } = props;
  const whose = own ? 'mine' : undefined;
  const all = useQuery({
    queryKey: qk.books({ whose, every: true }),
    queryFn: () => everyBook(whose ? { whose } : {}),
  });
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<BookSummary[]>([]);
  const groups = useMemo(() => {
    const out = new Set(without);
    const by = new Set(authors?.map((a) => a.id));
    const found = (all.data ?? []).filter((b) => !out.has(b.id) && matchesBook(b, q));
    const same = found.filter((b) => b.authors.some((a) => by.has(a.id)));
    const rest = same.length ? found.filter((b) => !same.includes(b)) : found;
    return [
      { label: 'By the same author', items: same },
      { label: same.length ? 'Other books' : '', items: rest },
    ].filter((g) => g.items.length);
  }, [all.data, without, authors, q]);

  const row = (b: BookSummary) => {
    const on = picked.some((p) => p.id === b.id);
    return (
      <button
        key={b.id}
        type="button"
        role={multiple ? 'checkbox' : undefined}
        aria-checked={multiple ? on : undefined}
        className="row !rounded-none !px-6"
        // Hundreds of rows: only those in view are drawn.
        style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 64px' }}
        disabled={busy}
        onClick={() => {
          if (!multiple) return onPick([b]);
          setPicked((p) => (on ? p.filter((x) => x.id !== b.id) : [...p, b]));
          props.onPickedChange?.();
        }}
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
        {multiple && (
          <span
            className={`flex h-6 w-6 flex-none items-center justify-center rounded-md border-2 ${on ? 'border-primary-fill bg-primary-fill text-on-primary-fill' : 'border-outline'}`}
          >
            {on && <Check size={16} strokeWidth={3} />}
          </span>
        )}
      </button>
    );
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      closeButton
      footer={
        multiple ? (
          <>
            <span className="flex-1" />
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!picked.length || busy}
              onClick={() => onPick(picked)}
            >
              {busy && <Spinner className="!h-4 !w-4" label="" />}
              {picked.length ? `Add ${plural(picked.length, 'book')}` : 'Add'}
            </button>
          </>
        ) : undefined
      }
    >
      {note && (
        <p className="mb-3 text-caption text-text-muted">
          {typeof note === 'function' ? note(picked) : note}
        </p>
      )}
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
          <p className="px-6 pt-4 text-caption text-danger">Your books couldn’t be loaded.</p>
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
