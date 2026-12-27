import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Ellipsis, RotateCcw, Trash2 } from 'lucide-react';
import { OTHERS_KEEP, type TrashItem } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { Cover } from '../components/Cover';
import { Dialog } from '../components/Dialog';
import { MenuButton } from '../components/Menu';
import { useSnack } from '../components/Snackbar';
import { EmptyState, PageLoading } from '../components/ui';
import { authorLine, plural } from '../lib/format';

/** "Permanently deleted in 12 days" */
export function deleteAfterLabel(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const days = Math.ceil((new Date(iso).getTime() - now) / 86_400_000);
  if (days <= 0) return 'Pending permanent deletion';
  if (days === 1) return 'Permanently deleted in 1 day';
  return `Permanently deleted in ${days} days`;
}

export function TrashPage() {
  const trash = useQuery({ queryKey: qk.trash, queryFn: api.trash });
  const qc = useQueryClient();
  const say = useSnack();
  const [forGood, setForGood] = useState<TrashItem | null>(null);
  const [emptying, setEmptying] = useState(false);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['library'] });
    void qc.invalidateQueries({ queryKey: ['study'] });
  };
  const restore = useMutation({
    mutationFn: (b: TrashItem) => api.restoreBook(b.id),
    onSuccess: (_r, b) => {
      refresh();
      say(`Restored “${b.title}”.${b.shared ? ' Everyone on this server can open it again.' : ''}`);
    },
    onError: (e) => say(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (b: TrashItem) => api.deleteFromTrash(b.id),
    onSuccess: (_r, b) => {
      setForGood(null);
      refresh();
      say(`Permanently deleted “${b.title}”.`);
    },
    onError: (e) => say(errorMessage(e)),
  });
  const empty = useMutation({
    mutationFn: () => api.emptyTrash(),
    onSuccess: (r) => {
      setEmptying(false);
      refresh();
      say(`Permanently deleted ${plural(r.deleted, 'book')}.`);
    },
    onError: (e) => say(errorMessage(e)),
  });

  if (trash.isPending) return <PageLoading />;
  const items = trash.data?.items ?? [];

  return (
    <div className="mx-auto flex max-w-[880px] flex-col gap-2">
      <div className="-mx-2 -mt-2 flex items-center lg:-mt-4">
        <Link to="/settings" className="iconbtn" aria-label="Back to Settings">
          <ChevronLeft size={24} />
        </Link>
      </div>
      <h1 className="text-display">Trash</h1>

      {items.length === 0 ? (
        <EmptyState icon={<Trash2 size={28} />} title="The trash is empty" />
      ) : (
        <>
          <div className="card divide-y divide-border" data-testid="trash-list">
            {items.map((b) => (
              <div
                key={b.id}
                className="flex min-h-[72px] items-center gap-4 py-3 pr-2 pl-4"
                data-testid="trash-row"
              >
                <Cover book={b} variant="thumb" size="sm" className="w-10 flex-none" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body">{b.title}</p>
                  <p className="truncate text-caption text-text-muted">
                    {[
                      b.deleteAfter && deleteAfterLabel(b.deleteAfter),
                      b.shared && 'Shared',
                      authorLine(b.authors),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => restore.mutate(b)}
                  disabled={restore.isPending}
                >
                  <RotateCcw size={18} /> Restore
                </button>
                <MenuButton label={`Options for ${b.title}`} icon={<Ellipsis size={22} />}>
                  {(close) => (
                    <button
                      role="menuitem"
                      type="button"
                      className="danger"
                      onClick={() => (close(), setForGood(b))}
                    >
                      <Trash2 size={20} strokeWidth={1.75} /> Delete permanently
                    </button>
                  )}
                </MenuButton>
              </div>
            ))}
          </div>
          <div className="mt-4">
            <button
              type="button"
              className="btn btn-sm btn-danger-outline"
              onClick={() => setEmptying(true)}
              data-testid="empty-trash"
            >
              Empty trash
            </button>
          </div>
        </>
      )}

      <Dialog
        open={!!forGood}
        onClose={() => setForGood(null)}
        title={`Permanently delete “${forGood?.title ?? ''}”?`}
        footer={
          <>
            <span className="flex-1" />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setForGood(null)}
              data-autofocus
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={() => forGood && remove.mutate(forGood)}
              disabled={remove.isPending}
            >
              Delete
            </button>
          </>
        }
      >
        <p className="text-body">Its files, places, notes and cards are deleted too.</p>{' '}
        {forGood?.shared && <p className="mt-3 text-body">{OTHERS_KEEP}</p>}
      </Dialog>

      <Dialog
        open={emptying}
        onClose={() => setEmptying(false)}
        title={`Permanently delete ${plural(items.length, 'book')}?`}
        footer={
          <>
            <span className="flex-1" />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setEmptying(false)}
              data-autofocus
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={() => empty.mutate()}
              disabled={empty.isPending}
            >
              Empty trash
            </button>
          </>
        }
      >
        <p className="text-body">
          {items.length === 1 ? 'Its' : 'Their'} files, places, notes and cards are deleted too.
        </p>
        {items.some((b) => b.shared) && <p className="mt-3 text-body">{OTHERS_KEEP}</p>}
      </Dialog>
    </div>
  );
}
