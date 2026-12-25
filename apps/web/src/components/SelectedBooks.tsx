import { X } from 'lucide-react';
import type { BookSummary } from '@carrel/shared';
import { authorLine, plural } from '../lib/format';
import { useListSays } from '../lib/how-sure';
import { Dialog } from './Dialog';

/** What is selected, by title, also what a search or a filter has put out of sight. */
export function SelectedBooks({
  books,
  onlyMine,
  onRemove,
  onClose,
}: {
  books: BookSummary[];
  /** Mark those that aren't shared, where that matters. */
  onlyMine?: boolean;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const says = useListSays();
  return (
    <Dialog
      open
      onClose={onClose}
      title={`${plural(books.length, 'book')} selected`}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose} data-autofocus>
            Close
          </button>
        </>
      }
    >
      <ul className="-mx-6 flex flex-col" data-testid="selected-books">
        {books.map((b) => (
          <li
            key={b.id}
            className="row !rounded-none !py-1 !pr-3 !pl-6"
            // Hundreds of rows: only those in view are drawn.
            style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 56px' }}
          >
            <span className="grow">
              <span className="truncate text-body">{b.title}</span>
              <span className="truncate text-caption text-text-muted">
                {[authorLine(b.authors), onlyMine && !b.shared && says(b) && 'Only you see it']
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            <button
              type="button"
              className="iconbtn flex-none"
              aria-label={`Leave out ${b.title}`}
              onClick={() => onRemove(b.id)}
            >
              <X size={20} />
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
