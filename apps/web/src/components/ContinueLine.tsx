import { Link } from '@tanstack/react-router';
import { X } from 'lucide-react';
import type { BookSummary } from '@carrel/shared';
import { Cover } from './Cover';

/**
 * Carrel has opened somewhere that Continue isn't in sight: one line keeps the book one is in a tap away, as it is
 * on the front page.
 */
export function ContinueLine({ book, onDismiss }: { book: BookSummary; onDismiss: () => void }) {
  return (
    <aside
      className="fixed right-[calc(16px+var(--ask-w))] left-4 z-20 mx-auto flex max-w-[420px] items-center gap-1 rounded-[16px] border border-border bg-surface p-1.5 shadow-md"
      style={{ bottom: 'var(--snack-bottom)' }}
      aria-label="Continue"
    >
      <Link
        to="/books/$bookId"
        params={{ bookId: book.id }}
        className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-[12px] px-1.5 hover:bg-surface-2"
      >
        <Cover book={book} variant="thumb" size="sm" className="w-8 flex-none" />
        <span className="min-w-0 flex-1">
          <span className="block text-caption text-text-muted">Continue</span>
          <span className="block truncate text-body-strong">{book.title}</span>
        </span>
      </Link>
      <button
        type="button"
        className="iconbtn flex-none"
        aria-label="Dismiss Continue"
        onClick={onDismiss}
      >
        <X size={20} />
      </button>
    </aside>
  );
}
