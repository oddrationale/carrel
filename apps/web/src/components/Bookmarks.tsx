import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bookmark as BookmarkIcon, Ellipsis, Trash2 } from 'lucide-react';
import type { ReaderBookmark } from '@carrel/reader';
import { newAnswerId } from '@carrel/client';
import type { Bookmark, Locator } from '@carrel/shared';
import { api, ApiError, errorMessage, qk, queryClient } from '../lib/api';
import { meQuery } from '../lib/places';
import { pct } from '../lib/format';
import { Dialog } from './Dialog';
import { useSnack } from './Snackbar';
import { Segmented } from './ui';
import { barButton, PALETTE, type Pal } from './reader-parts';

/** Where a new bookmark goes: what the reader says about the page, or the player about the moment. */
export interface BookmarkPlace {
  locator: Omit<Locator, 'editionId'>;
  fraction: number;
  label: string;
}

const failed = (verb: 'save' | 'delete', err: unknown) =>
  err instanceof ApiError && err.status === 0
    ? `Can’t ${verb} the bookmark. Check your connection and try again.`
    : errorMessage(err);

const update = async (change: (list: Bookmark[]) => Bookmark[]) => {
  // (A list asked for before the change mustn't undo it.)
  await queryClient.cancelQueries({ queryKey: qk.bookmarks });
  queryClient.setQueryData<Bookmark[]>(qk.bookmarks, (old) => old && change(old));
  void queryClient.invalidateQueries({ queryKey: qk.bookmarks });
};

/** What says where a bookmark is in an ebook. */
export const chapterAndPercent = (b: Bookmark) => [b.label, `${pct(b.fraction)}%`];

/**
 * The bookmarks of the book that is open, for the readers and the player. `where` gives the parts that say
 * where one is; without a name the first is its title.
 */
export function useBookmarks(
  editionId: string,
  where: (b: Bookmark) => string[] = chapterAndPercent,
) {
  const say = useSnack();
  const userId = useQuery(meQuery).data?.user?.id;
  const all = useQuery({
    queryKey: qk.bookmarks,
    queryFn: async () => (await api.bookmarks())!.bookmarks,
  });
  const list = useMemo(
    () =>
      (all.data ?? [])
        .filter((b) => b.editionId === editionId)
        .sort((a, b) => a.fraction - b.fraction || a.createdAt.localeCompare(b.createdAt)),
    [all.data, editionId],
  );
  /** For the reader, which answers with the ids of those on the page. */
  const places = useMemo<ReaderBookmark[]>(
    () => list.map((b) => ({ id: b.id, cfi: b.locator.cfi, href: b.locator.href })),
    [list],
  );
  const [here, setHere] = useState<string[]>([]);
  const onPage = list.find((b) => here.includes(b.id));
  const [editing, setEditing] = useState<Bookmark | null>(null);
  const [adding, setAdding] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  const put = async (b: Bookmark) => {
    const { id, ...body } = b;
    const saved = await api.putBookmark(id, { ...body, userId: userId! });
    await update((old) => [...old.filter((x) => x.id !== id), saved]);
    return saved;
  };

  const add = async ({ locator, fraction, label }: BookmarkPlace) => {
    setAdding(true);
    const now = new Date().toISOString();
    try {
      const saved = await put({
        id: newAnswerId(),
        editionId,
        locator: { ...locator, editionId },
        fraction,
        label: label.slice(0, 500), // the most the server takes
        name: null,
        createdAt: now,
        changedAt: now,
      });
      // (The list may not have loaded, and the button has to know about this one.)
      queryClient.setQueryData<Bookmark[]>(qk.bookmarks, (old) =>
        old?.some((b) => b.id === saved.id) ? old : [...(old ?? []), saved],
      );
      say('Bookmark added.', 'Add name', () => setEditing(saved));
    } catch (err) {
      say(failed('save', err));
    } finally {
      setAdding(false);
    }
  };

  return {
    list,
    places,
    setHere,
    where,
    loadError: all.isLoadingError,
    edit: setEditing,
    /** Filled while the page has a bookmark; it then opens the first one. No `pal`: the app's colours. */
    button: (place: BookmarkPlace | null, pal?: Pal) => (
      <button
        ref={button}
        type="button"
        className="iconbtn"
        style={
          pal &&
          (onPage ? { color: 'var(--color-primary)', background: pal.tonal } : barButton(pal))
        }
        aria-label={onPage ? 'Edit bookmark' : 'Add bookmark'}
        title={onPage ? 'Edit bookmark' : 'Add bookmark'}
        disabled={!place || !userId || adding}
        onClick={() => (onPage ? setEditing(onPage) : place && void add(place))}
        data-testid="bookmark-button"
      >
        <BookmarkIcon size={22} fill={onPage ? 'currentColor' : 'none'} />
      </button>
    ),
    dialog: editing && (
      <BookmarkDialog
        key={editing.id}
        bookmark={editing}
        where={where(editing).filter(Boolean).join(' · ')}
        fallback={button}
        onClose={() => setEditing(null)}
        onSave={async (name) => {
          // Later than the change before, also when this computer's clock is behind.
          const at = Math.max(Date.now(), Date.parse(editing.changedAt) + 1);
          await put({ ...editing, name, changedAt: new Date(at).toISOString() });
        }}
        onDelete={async () => {
          await api.deleteBookmark(editing.id, userId!);
          await update((old) => old.filter((b) => b.id !== editing.id));
        }}
      />
    ),
  };
}

export type Bookmarks = ReturnType<typeof useBookmarks>;

function BookmarkDialog({
  bookmark,
  where,
  fallback,
  onClose,
  onSave,
  onDelete,
}: {
  bookmark: Bookmark;
  where: string;
  /** Gets the focus when what opened this is gone: a deleted row, a message. */
  fallback: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onSave: (name: string | null) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [name, setName] = useState(bookmark.name ?? '');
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
        (tab ?? fallback.current)?.focus();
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
      setError(failed(verb, err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Bookmark"
      width={420}
      footer={
        <>
          <button
            type="button"
            className="btn btn-text btn-danger -ml-3"
            disabled={busy}
            onClick={() => void run('delete', onDelete)}
          >
            <Trash2 size={18} /> Delete
          </button>
          <span className="flex-1" />
          <button type="button" className="btn btn-text" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="bookmark-form" className="btn btn-primary" disabled={busy}>
            Save
          </button>
        </>
      }
    >
      <form
        id="bookmark-form"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run('save', () => onSave(name.trim() || null));
        }}
      >
        <p className="text-caption text-text-muted">{where}</p>
        <div className="field">
          <label htmlFor="bookmark-name">Name</label>
          <input
            id="bookmark-name"
            className="input"
            maxLength={500}
            autoComplete="off"
            data-autofocus
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {error && (
            <p className="err" role="alert">
              {error}
            </p>
          )}
        </div>
      </form>
    </Dialog>
  );
}

/** The contents and the bookmarks beside them: in the reader's panel, and in the player's dialog. */
export function ContentsTabs({
  marks,
  pal,
  label,
  onGo,
  children,
}: {
  marks: Bookmarks;
  /** The page's colours. No `pal`: the app's, in a dialog. */
  pal?: Pal;
  /** What the first tab is called, as the button that opens the panel. */
  label: string;
  onGo: (locator: Locator) => void;
  children: ReactNode;
}) {
  const [tab, setTab] = useState<'contents' | 'bookmarks'>('contents');
  return (
    <>
      <div
        className={`sticky z-10 px-5 pb-3 ${pal ? 'top-0' : 'dialog-tabs -top-2'}`}
        style={
          pal &&
          ({
            background: pal.surface,
            '--color-surface-2': `color-mix(in srgb, ${pal.ink} 7%, transparent)`,
            '--color-text': pal.ink,
            '--color-text-muted': pal.muted,
            '--seg-on': pal === PALETTE.dark ? '#34343a' : pal.surface,
          } as React.CSSProperties)
        }
      >
        <Segmented
          className={pal ? 'reader-seg' : ''}
          label="Show"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'contents', label },
            { value: 'bookmarks', label: 'Bookmarks', count: marks.list.length },
          ]}
        />
      </div>
      {tab === 'contents' ? (
        children
      ) : !marks.list.length ? (
        <p className="px-5 text-caption text-text-muted" style={pal && { color: pal.muted }}>
          {marks.loadError ? 'Can’t load your bookmarks.' : 'No bookmarks.'}
        </p>
      ) : (
        <ol className="flex flex-col">
          {marks.list.map((b) => {
            const parts = marks.where(b).filter(Boolean);
            const title = b.name || parts.shift();
            return (
              <li key={b.id} className="flex items-center pr-2">
                <button
                  type="button"
                  className="flex min-h-14 min-w-0 flex-1 flex-col justify-center py-2 pr-2 pl-5 text-left hover:bg-[color-mix(in_srgb,currentColor_6%,transparent)]"
                  onClick={() => onGo(b.locator)}
                >
                  <span className="w-full break-words">{title}</span>
                  <span
                    className="text-caption text-text-muted tabular"
                    style={pal && { color: pal.muted }}
                  >
                    {parts.join(' · ')}
                  </span>
                </button>
                <button
                  type="button"
                  className="iconbtn flex-none"
                  style={pal && { color: pal.ink }}
                  aria-label={`Edit bookmark: ${title}`}
                  onClick={() => marks.edit(b)}
                >
                  <Ellipsis size={20} />
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
