import { Link } from '@tanstack/react-router';
import { Check } from 'lucide-react';
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import type { BookSummary } from '@carrel/shared';
import { useBookSelection, useBookSelectionOrder } from './BookSelection';

export function BookControl({
  book,
  className,
  testId,
  row,
  style,
  children,
}: {
  book: BookSummary;
  className: string;
  style?: CSSProperties;
  testId?: string;
  row?: boolean;
  children: ReactNode;
}) {
  const selection = useBookSelection();
  const order = useBookSelectionOrder();
  const active = selection?.state.active ?? false;
  // On the shelf that books are being chosen for: it shows as ticked, and can't be chosen.
  const taken = !!selection?.destination?.taken.has(book.id);
  const checked = taken || (selection?.state.books.has(book.id) ?? false);
  const hold = useRef<{ x: number; y: number; timer: number } | undefined>(undefined);
  const held = useRef(false);
  const cancelHold = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = undefined;
  };
  useEffect(() => cancelHold, []);

  const link = (
    <Link
      to="/books/$bookId"
      params={{ bookId: book.id }}
      className={className}
      style={style}
      data-testid={testId}
      role={active ? 'checkbox' : undefined}
      aria-checked={active ? checked : undefined}
      aria-disabled={(active && taken) || undefined}
      onKeyDown={(event) => {
        if (!selection || !active || event.key !== ' ') return;
        event.preventDefault();
        if (!taken) selection.select(book, event.shiftKey, order);
      }}
      onClick={(event) => {
        if (!selection) return;
        if (held.current && event.detail > 0) {
          held.current = false;
          event.preventDefault();
        } else if (active || event.shiftKey) {
          event.preventDefault();
          if (!taken) selection.select(book, event.shiftKey, order);
        }
      }}
      onPointerDown={(event) => {
        held.current = false;
        if (!selection || event.pointerType !== 'touch') return;
        cancelHold();
        hold.current = {
          x: event.clientX,
          y: event.clientY,
          timer: window.setTimeout(() => {
            // While choosing, holding another book takes all from the last one up to it, as Shift does.
            if (!checked) selection.select(book, active, order);
            held.current = true;
          }, 450),
        };
      }}
      onPointerMove={(event) => {
        if (
          hold.current &&
          Math.hypot(event.clientX - hold.current.x, event.clientY - hold.current.y) > 10
        )
          cancelHold();
      }}
      onPointerUp={cancelHold}
      onPointerCancel={cancelHold}
      onPointerLeave={cancelHold}
      onContextMenu={(event) => {
        // iOS can open a link preview before dispatching a click on a touch hold.
        if (
          selection &&
          (hold.current ||
            held.current ||
            (event.nativeEvent as PointerEvent).pointerType === 'touch')
        )
          event.preventDefault();
      }}
    >
      {children}
    </Link>
  );
  if (!selection) return link;
  return (
    <div className="group/select relative min-w-0 select-none [-webkit-touch-callout:none]">
      {link}
      <button
        type="button"
        aria-label={
          taken
            ? `${book.title} is on this shelf already`
            : `${checked ? 'Deselect' : 'Select'} ${book.title}`
        }
        aria-pressed={checked}
        disabled={taken}
        className={`absolute z-[1] grid size-9 place-items-center rounded-full border shadow-sm ${row ? 'top-1/2 left-1 -translate-y-1/2' : 'top-1 right-1'} ${active ? '' : 'opacity-0 group-hover/select:opacity-100 group-focus-within/select:opacity-100'} ${taken ? 'border-outline bg-surface-2 text-text-muted' : checked ? 'border-primary-fill bg-primary-fill text-on-primary-fill' : 'border-outline bg-surface text-text-muted'}`}
        onClick={(event) => selection.select(book, event.shiftKey, order)}
      >
        {(!active || checked) && <Check size={19} aria-hidden />}
      </button>
    </div>
  );
}
