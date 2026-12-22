import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { shortTitle } from '@carrel/client';
import { api, errorMessage, qk } from '../lib/api';
import { Dialog } from '../components/Dialog';
import { useSnack } from '../components/Snackbar';
import { Switch } from '../components/ui';
import { useLibrarian } from './context';

/** "Moby-Dick · no spoilers", with what that means and the switch for this book. */
export function ScopeLine({
  book,
  protect,
  onProtect,
}: {
  book?: { id: string; title: string };
  protect?: boolean;
  onProtect: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const { name } = useLibrarian();
  const qc = useQueryClient();
  const say = useSnack();
  if (!book) return <p className="truncate text-caption text-text-muted">Your library</p>;
  const change = async (on: boolean) => {
    onProtect(on);
    try {
      qc.setQueryData(qk.book(book.id), await api.updateBook(book.id, { spoilerProtection: on }));
    } catch (e) {
      onProtect(!on);
      say(errorMessage(e));
    }
  };
  return (
    <>
      <button
        type="button"
        className="flex max-w-full items-center gap-1 text-caption text-text-muted hover:text-text"
        onClick={() => setOpen(true)}
        data-testid="spoiler-line"
      >
        <span className="truncate">{shortTitle(book.title)}</span>
        <span className="flex-none">· {protect === false ? 'spoilers on' : 'no spoilers'}</span>
        <Info size={14} className="flex-none" aria-hidden />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="No spoilers">
        <div className="flex items-start gap-4 pb-4">
          <p className="flex-1 text-body text-text-muted">
            {name} reads only as far as you’ve got in this book, in the ebook or the audiobook. It
            asks before it looks further.
          </p>
          <Switch
            label={`No spoilers for ${book.title}`}
            checked={protect !== false}
            onChange={(on) => void change(on)}
          />
        </div>
      </Dialog>
    </>
  );
}
