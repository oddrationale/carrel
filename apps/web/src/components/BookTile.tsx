import { Link } from '@tanstack/react-router';
import { BookOpen, Headphones } from 'lucide-react';
import type { BookSummary } from '@carrel/shared';
import { Cover } from './Cover';
import { ProgressBar } from './ui';
import { authorLine, pct } from '../lib/format';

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

/** Grid tile: cover, optional progress, title and author (as on the prototype's shelves). */
export function BookTile({
  book,
  showProgress = false,
  coverVariant = 'shelf',
}: {
  book: BookSummary;
  showProgress?: boolean;
  coverVariant?: 'full' | 'shelf';
}) {
  const p = book.progress;
  return (
    <Link
      to="/books/$bookId"
      params={{ bookId: book.id }}
      className="group flex min-w-0 flex-col gap-2 rounded-md focus-visible:outline-offset-4"
      data-testid="book-tile"
    >
      <Cover
        book={book}
        variant={coverVariant}
        size="sm"
        className="w-full transition-transform duration-150 group-hover:-translate-y-0.5"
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
        <span className="clamp2 text-[15px] leading-5 font-medium group-hover:underline group-hover:decoration-1 group-hover:underline-offset-2">
          {book.title}
        </span>
        <span className="truncate text-caption text-text-muted">{authorLine(book.authors)}</span>
      </div>
    </Link>
  );
}

/** List row: thumbnail, title, author, formats and progress. */
export function BookListRow({ book }: { book: BookSummary }) {
  const p = book.progress;
  return (
    <Link
      to="/books/$bookId"
      params={{ bookId: book.id }}
      className="row row-tall"
      data-testid="book-row"
    >
      <Cover book={book} variant="thumb" size="sm" className="w-10" />
      <div className="grow">
        <span className="truncate text-body">{book.title}</span>
        <span className="truncate text-caption text-text-muted">
          {authorLine(book.authors)}
          {book.year ? ` · ${book.year}` : ''}
        </span>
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
    </Link>
  );
}
