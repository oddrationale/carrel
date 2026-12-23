import { useState } from 'react';
import type { BookSummary } from '@carrel/shared';

type CoverBook = Pick<
  BookSummary,
  'title' | 'authors' | 'coverUrl' | 'coverColor' | 'coverInk' | 'coverAspect'
>;

function lum(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

function inkFor(bg: string): string {
  return lum(bg) > 0.6 ? '#1d1d1b' : '#f4f1ea';
}

function wrap(title: string, max: number, maxLines: number): string[] {
  const words = title.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > max && cur) {
      lines.push(cur.trim());
      cur = w;
    } else cur += ' ' + w;
  }
  lines.push(cur.trim());
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].replace(/[\s,;:]*$/, '') + '…';
    return kept;
  }
  return lines;
}

/** Clean up Gutenberg-style titles for the placeholder ("Frankenstein; or, The modern Prometheus" → "Frankenstein"). */
function coverTitle(title: string): string {
  return (
    title
      .split(/;\s*or,?\s/i)[0]
      .split(/:\s/)[0]
      .trim() || title
  );
}

/**
 * Typographic placeholder (as in the prototype): title in Literata on the book's calm colour, a short
 * rule and the author. `variant="thumb"` draws a big initial, for list rows.
 */
function Placeholder({ book, variant }: { book: CoverBook; variant: 'full' | 'shelf' | 'thumb' }) {
  const bg = book.coverColor || '#c9d6cf';
  const ink = book.coverInk || inkFor(bg);
  const title = coverTitle(book.title);
  if (variant === 'thumb') {
    const ini = title
      .replace(/^(The|A|An)\s+/i, '')
      .charAt(0)
      .toUpperCase();
    return (
      <svg viewBox="0 0 200 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect width="200" height="300" fill={bg} />
        <text
          x="100"
          y="196"
          textAnchor="middle"
          fontFamily="Literata Variable, Literata, Georgia, serif"
          fontWeight="600"
          fontSize="150"
          fill={ink}
        >
          {ini}
        </text>
        <rect x="76" y="248" width="48" height="5" fill={ink} opacity="0.8" />
      </svg>
    );
  }
  const lines = wrap(title, 12, 5);
  const author = book.authors[0]?.name ?? '';
  return (
    <svg viewBox="0 0 200 300" aria-hidden="true">
      <rect width="200" height="300" fill={bg} />
      {lines.map((l, i) => (
        <text
          key={i}
          x="18"
          y={46 + i * 25}
          fontFamily="Literata Variable, Literata, Georgia, serif"
          fontWeight="600"
          fontSize="21"
          fill={ink}
        >
          {l}
        </text>
      ))}
      {variant === 'shelf' || !author ? (
        <rect x="18" y="262" width="36" height="3" fill={ink} />
      ) : (
        <>
          <rect x="18" y="248" width="32" height="2" fill={ink} />
          <text
            x="18"
            y="274"
            fontFamily="Instrument Sans Variable, Instrument Sans, Helvetica, Arial, sans-serif"
            fontSize="13"
            fill={ink}
            opacity="0.85"
          >
            {author.length > 26 ? author.slice(0, 25) + '…' : author}
          </text>
        </>
      )}
    </svg>
  );
}

const BOOK = 2 / 3;

/**
 * A cover in its own shape, never cropped: most audiobook covers are square. It stands in a 2:3 slot as
 * wide as `className` says, so shelves line up; `hug` drops the slot unless the cover is narrower than
 * 2:3, which would otherwise grow as tall as it likes.
 */
export function Cover({
  book,
  variant = 'full',
  size,
  hug = false,
  className = '',
}: {
  book: CoverBook;
  variant?: 'full' | 'shelf' | 'thumb';
  /** 'sm' asks the server for the ~320px cover */
  size?: 'sm' | 'lg';
  hug?: boolean;
  className?: string;
}) {
  const [natural, setNatural] = useState<number>();
  const [failed, setFailed] = useState(false);
  const light = lum(book.coverColor || '#888888') > 0.7;
  const src =
    book.coverUrl && !failed
      ? book.coverUrl + (size === 'sm' ? (book.coverUrl.includes('?') ? '&' : '?') + 'size=sm' : '')
      : null;
  const aspect = (src && (book.coverAspect ?? natural)) || BOOK;
  // Close to 2:3 counts as 2:3, so rows line up.
  const shape = Math.abs(aspect / BOOK - 1) < 0.05 ? BOOK : aspect;
  const hugs = hug && shape >= BOOK;
  const art = (
    <span
      className={`cv ${light ? 'light' : ''} ${hugs ? className : ''}`}
      style={{
        aspectRatio: shape,
        ...(hugs ? {} : shape < BOOK ? { height: '100%' } : { width: '100%' }),
      }}
    >
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          onLoad={(e) => {
            const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
            if (!book.coverAspect && h) setNatural(w / h);
          }}
          draggable={false}
        />
      ) : (
        <Placeholder book={book} variant={variant} />
      )}
    </span>
  );
  if (hugs) return art;
  return (
    <span className={`cv-slot ${variant === 'thumb' ? 'items-center' : 'items-end'} ${className}`}>
      {art}
    </span>
  );
}
