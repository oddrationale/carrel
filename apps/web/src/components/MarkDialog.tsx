import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import { Trash2 } from 'lucide-react';
import { ApiError, errorMessage, queryClient } from '../lib/api';
import { Dialog } from './Dialog';

/** What bookmarks and highlights have in common. */
export type MarkKind = 'bookmark' | 'highlight';

export const failed = (verb: 'save' | 'delete', kind: MarkKind, err: unknown) =>
  err instanceof ApiError && err.status === 0
    ? `Can’t ${verb} the ${kind}. Check your connection and try again.`
    : errorMessage(err);

export const updateList = async <T,>(queryKey: readonly string[], change: (list: T[]) => T[]) => {
  // (A list asked for before the change mustn't undo it.)
  await queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData<T[]>(queryKey, (old) => old && change(old));
  void queryClient.invalidateQueries({ queryKey });
};

/** A bookmark or a highlight, to change or delete. It stays open with what was typed when that fails. */
export function MarkDialog({
  kind,
  title,
  where,
  width = 420,
  fallback,
  onClose,
  onSave,
  onDelete,
  children,
}: {
  kind: MarkKind;
  title: string;
  where: string;
  width?: number;
  /** Gets the focus when what opened this is gone: a deleted row, a message. */
  fallback?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSave: () => Promise<void>;
  /** Not given for one that isn't saved yet */
  onDelete?: () => Promise<void>;
  children: ReactNode;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(
    () => () => {
      // (After the dialog has given the focus back, if it could.)
      window.setTimeout(() => {
        if (document.activeElement !== document.body) return;
        const tab = document.querySelector<HTMLElement>(
          ':is(#reader-panel, .dialog) [aria-checked="true"]',
        );
        (tab ?? fallback?.current)?.focus();
      });
    },
    [fallback],
  );
  const run = async (verb: 'save' | 'delete', work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
      onClose();
    } catch (err) {
      setError(failed(verb, kind, err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      width={width}
      footer={
        <>
          {onDelete && (
            <button
              type="button"
              className="btn btn-text btn-danger -ml-3"
              disabled={busy}
              onClick={() => void run('delete', onDelete)}
            >
              <Trash2 size={18} /> Delete
            </button>
          )}
          <span className="flex-1" />
          <button type="button" className="btn btn-text" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="mark-form" className="btn btn-primary" disabled={busy}>
            Save
          </button>
        </>
      }
    >
      <form
        id="mark-form"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run('save', onSave);
        }}
      >
        <p className="text-caption text-text-muted">{where}</p>
        {children}
        {error && (
          <p className="text-caption text-danger" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
