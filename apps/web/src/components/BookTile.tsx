import { BookOpen, Headphones, Users } from 'lucide-react';
import { sharedLine, volumeLabel, type BookSummary } from '@carrel/shared';
import { BookControl } from './BookControl';
import { useBookSelection } from './BookSelection';
import { Cover } from './Cover';
import { ProgressBar } from './ui';
import { authorLine, pct } from '../lib/format';
import { useListSays } from '../lib/how-sure';

export function Formats({
  book,
  size = 16,
}: {
  book: Pick<BookSummary, 'hasEbook' | 'hasAudiobook'>;
  size?: number;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-text-muted">
      {book.hasEbook && <BookOpen size={size} strokeWidth={1.75} aria-label="Ebook" />}
      {book.hasAudiobook && <Headphones size={size} strokeWidth={1.75} aria-label="Audiobook" />}
    </span>
  );
}

/**
 * After the author: that everyone here sees this book. Others' books say whose they are; one's own only have the
 * sign, unless there's room (`full`), since they can be many. Nothing while it isn't sure.
 */
export function SharedMark({ book, full = false }: { book: BookSummary; full?: boolean }) {
  const says = useListSays()(book);
  const line = sharedLine(book);
  if (!line || !says) return null;
  return (
    <span
      className="relative ml-2 inline-flex max-w-[60%] flex-none items-center gap-1"
      title={line}
    >
      <Users size={14} strokeWidth={1.75} className="flex-none" aria-hidden />
      {full ? <span className="truncate">{line}</span> : <span className="sr-only">{line}</span>}
    </span>
  );
}

/** Grid tile: cover, optional progress, title and author (as on the prototype's shelves). */
export function BookTile({
  book,
  showProgress = false,
  coverVariant = 'shelf',
  series,
}: {
  book: BookSummary;
  showProgress?: boolean;
  coverVariant?: 'full' | 'shelf';
  /** It is among its series, and says which volume it is */
  series?: boolean;
}) {
  const p = book.progress;
  const taken = !!useBookSelection()?.destination?.taken.has(book.id);
  return (
    <BookControl
      book={book}
      className="group flex min-w-0 flex-col gap-2 rounded-md focus-visible:outline-offset-4"
      testId="book-tile"
    >
      <Cover
        book={book}
        variant={coverVariant}
        size="sm"
        className={`w-full transition-transform duration-150 ${taken ? 'opacity-50' : 'group-hover:-translate-y-0.5'}`}
      />
      {showProgress && p && (
        <div className="flex items-center gap-2 pt-1">
          <ProgressBar
            fraction={p.fraction}
            className="flex-1"
            label={`${pct(p.fraction)}% ${p.kind === 'audiobook' ? 'listened' : 'read'}`}
          />
          {p.kind === 'audiobook' ? (
            <Headphones size={14} className="flex-none text-text-muted" aria-hidden />
          ) : (
            <BookOpen size={14} className="flex-none text-text-muted" aria-hidden />
          )}
        </div>
      )}
      <div className="flex min-w-0 flex-col">
        {series && volumeLabel(book) && (
          <span className="text-caption text-text-muted">{volumeLabel(book)}</span>
        )}
        <span className="clamp2 text-[15px] leading-5 font-medium group-hover:underline group-hover:decoration-1 group-hover:underline-offset-2">
          {book.title}
        </span>
        <span className="flex min-w-0 text-caption text-text-muted">
          <span className="truncate">{authorLine(book.authors)}</span>
          {!book.sharedBy && <SharedMark book={book} />}
        </span>
        {book.sharedBy && (
          <span
            className="relative flex min-w-0 items-center gap-1 text-caption text-text-muted"
            data-testid="shared-by"
          >
            <Users size={14} strokeWidth={1.75} className="flex-none" aria-hidden />
            <span className="sr-only">Shared by </span>
            <span className="truncate">{book.sharedBy.name}</span>
          </span>
        )}
        {taken && <span className="text-caption font-medium text-text">On this shelf</span>}
      </div>
    </BookControl>
  );
}

/** List row: thumbnail, title, author, formats and progress. */
export function BookListRow({
  book,
  series,
}: {
  book: BookSummary;
  /** Says which series it is in, and which volume */
  series?: boolean;
}) {
  const p = book.progress;
  const taken = !!useBookSelection()?.destination?.taken.has(book.id);
  return (
    <BookControl book={book} className="row row-tall" testId="book-row" row>
      <Cover book={book} variant="thumb" size="sm" className="w-10" />
      <div className="grow">
        <span className="truncate text-body">{book.title}</span>
        <span className="flex min-w-0 text-caption text-text-muted">
          <span className="truncate">
            {authorLine(book.authors)}
            {book.year ? ` · ${book.year}` : ''}
          </span>
          <SharedMark book={book} full />
        </span>
        {series && book.series && (
          <span className="truncate text-caption text-text-muted">
            {[book.series.name, volumeLabel(book)].filter(Boolean).join(' · ')}
          </span>
        )}
        {taken && <span className="text-caption font-medium text-text">On this shelf</span>}
      </div>
      {p && (
        <span className="trail hidden w-40 sm:flex">
          <ProgressBar fraction={p.fraction} className="flex-1" label={`${pct(p.fraction)}%`} />
          <span className="tabular w-9 text-right text-time">{pct(p.fraction)}%</span>
        </span>
      )}
      <span className="trail">
        <Formats book={book} />
      </span>
    </BookControl>
  );
}
