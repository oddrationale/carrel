/**
 * The library as a list, for organizing: what each book has and who sees it. On a wide screen in columns, on a
 * narrow one in a line under the title. Only what says something in this library gets a column.
 */
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, Check } from 'lucide-react';
import { onlyYouLine, type BookFormat, type BookSummary } from '@carrel/shared';
import { BookControl } from './BookControl';
import { useBookSelection } from './BookSelection';
import { Cover } from './Cover';
import { authorLine, pct, volumeLabel } from '../lib/format';
import { FORMAT_NAMES, FORMAT_ORDER } from '../lib/filters';
import { libraryHomeOptions } from '../lib/library-queries';
import { useLibraries } from '../lib/libraries';
import { useMedia } from '../lib/use-media';
import { useListSort } from '../lib/views';

/** Shorter, to fit over a column of ticks */
const HEADINGS: Record<BookFormat, string> = { ...FORMAT_NAMES, audiobook: 'Audio' };

/** Who sees a book, in the fewest words. */
const audience = (book: BookSummary) =>
  book.sharedBy ? `From ${book.sharedBy.name}` : book.shared ? 'Everyone' : 'Only you';

function useColumns() {
  const home = useQuery(libraryHomeOptions).data;
  const { two } = useLibraries();
  return {
    formats: FORMAT_ORDER.filter((f) => home?.formats?.includes(f)),
    audience: two,
    progress: !!home?.hasProgress,
  };
}

export function BookList({ items, series }: { items: BookSummary[]; series?: boolean }) {
  const wide = useMedia('(min-width: 768px)');
  const columns = useColumns();
  if (!wide)
    return (
      <div className="-mx-4 flex flex-col">
        {items.map((book) => (
          <ShortRow key={book.id} book={book} columns={columns} series={series} />
        ))}
      </div>
    );
  const template = [
    'minmax(0, 1fr)',
    ...columns.formats.map(() => '80px'),
    ...(columns.audience ? ['132px'] : []),
    ...(columns.progress ? ['64px'] : []),
  ].join(' ');
  return (
    <div className="-mx-4 flex flex-col" data-testid="book-columns">
      <ColumnHeadings columns={columns} template={template} series={series} />
      {items.map((book) => (
        <Row key={book.id} book={book} columns={columns} template={template} series={series} />
      ))}
    </div>
  );
}

/** That a shared book has files that nobody else sees yet, such as ones a scan added. */
const OnlyYou = ({ book }: { book: BookSummary }) =>
  book.onlyYou ? <span className="text-caption text-text">{onlyYouLine(book.onlyYou)}</span> : null;

type Columns = ReturnType<typeof useColumns>;

function ColumnHeadings({
  columns,
  template,
  series,
}: {
  columns: Columns;
  template: string;
  series?: boolean;
}) {
  const { sort, setSort } = useListSort();
  const by = (value: 'title' | 'author', label: string) => (
    <button
      type="button"
      className={`-mx-2 flex min-h-10 items-center gap-1 rounded-[8px] px-2 hover:bg-surface-2 ${sort === value ? 'text-text' : ''}`}
      aria-pressed={sort === value}
      aria-label={`Sort by ${label.toLowerCase()}`}
      onClick={() => setSort(value)}
    >
      {label}
      {sort === value && <ArrowDown size={14} aria-hidden />}
    </button>
  );
  return (
    <div
      className="grid items-center gap-2 border-b border-border px-4 text-[13px] font-semibold text-text-muted"
      style={{ gridTemplateColumns: template }}
    >
      {/* (In line with the titles, past the covers.) */}
      <span className="flex gap-5 pl-12">
        {series ? (
          <span className="flex min-h-10 items-center">In series order</span>
        ) : (
          <>
            {by('title', 'Title')}
            {by('author', 'Author')}
          </>
        )}
      </span>
      {columns.formats.map((f) => (
        <span key={f} className="text-center" aria-hidden>
          {HEADINGS[f]}
        </span>
      ))}
      {columns.audience && <span aria-hidden>Who sees it</span>}
      {columns.progress && (
        <span className="text-right" aria-hidden>
          Read
        </span>
      )}
    </div>
  );
}

const useTaken = (book: BookSummary) => !!useBookSelection()?.destination?.taken.has(book.id);

/** Under a title: the author, and in a series which volume it is. */
const byline = (book: BookSummary, series?: boolean) =>
  [series && volumeLabel(book), authorLine(book.authors)].filter(Boolean).join(' · ');

function Row({
  book,
  columns,
  template,
  series,
}: {
  book: BookSummary;
  columns: Columns;
  template: string;
  series?: boolean;
}) {
  const taken = useTaken(book);
  const p = book.progress;
  return (
    <BookControl
      book={book}
      className="grid min-h-16 items-center gap-2 border-b border-border px-4 py-2 hover:bg-surface-2"
      style={{ gridTemplateColumns: template }}
      testId="book-row"
      row
    >
      <span className="flex min-w-0 items-center gap-4">
        <span className={`flex w-8 flex-none justify-center ${taken ? 'opacity-50' : ''}`}>
          <Cover book={book} variant="thumb" size="sm" className="w-8" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-body">{book.title}</span>
          <span className="truncate text-caption text-text-muted">{byline(book, series)}</span>
          <OnlyYou book={book} />
          {taken && <span className="text-caption font-medium">On this shelf</span>}
        </span>
      </span>
      {columns.formats.map((f) => (
        <span key={f} className="flex justify-center" data-format={f}>
          {book.formats?.includes(f) ? (
            <>
              <Check size={18} strokeWidth={2} className="text-primary" aria-hidden />
              <span className="sr-only">{FORMAT_NAMES[f]}</span>
            </>
          ) : (
            <span className="text-text-muted" aria-hidden>
              –
            </span>
          )}
        </span>
      ))}
      {columns.audience && (
        <span className="truncate text-caption" title={audience(book)}>
          {audience(book)}
        </span>
      )}
      {columns.progress && (
        <span className="tabular text-right text-time text-text-muted">
          {p ? (
            <>
              {pct(p.fraction)}%
              <span className="sr-only">{p.kind === 'audiobook' ? ' listened' : ' read'}</span>
            </>
          ) : null}
        </span>
      )}
    </BookControl>
  );
}

function ShortRow({
  book,
  columns,
  series,
}: {
  book: BookSummary;
  columns: Columns;
  series?: boolean;
}) {
  const taken = useTaken(book);
  const p = book.progress;
  const facts = [
    ...columns.formats.filter((f) => book.formats?.includes(f)).map((f) => FORMAT_NAMES[f]),
    ...(columns.audience ? [audience(book)] : []),
    ...(p ? [`${pct(p.fraction)}%`] : []),
  ];
  return (
    <BookControl book={book} className="row row-tall" testId="book-row" row>
      <Cover book={book} variant="thumb" size="sm" className="w-10" />
      <span className="grow">
        <span className="truncate text-body">{book.title}</span>
        <span className="truncate text-caption text-text-muted">{byline(book, series)}</span>
        {/* (A line breaks between facts, never inside one.) */}
        <span className="text-caption text-text-muted">
          {facts.map((fact, i) => (
            <span key={fact}>
              {i > 0 && ' · '}
              <span className="whitespace-nowrap">{fact}</span>
            </span>
          ))}
        </span>
        <OnlyYou book={book} />
        {taken && <span className="text-caption font-medium text-text">On this shelf</span>}
      </span>
    </BookControl>
  );
}
