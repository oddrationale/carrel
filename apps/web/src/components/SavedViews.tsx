/**
 * Saved views: saving what one is looking at under a name, the line that names the view one is in, and the views
 * under the libraries. They are each person's own.
 */
import { useId, useState, type FormEvent } from 'react';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, ChevronDown, Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { allShelves, VIEW_NAME_MAX, type BookSort, type SavedView } from '@carrel/shared';
import { ApiError } from '@carrel/client';
import { libraryRoute } from '../router';
import { api, errorMessage, qk } from '../lib/api';
import { libraryHomeOptions } from '../lib/library-queries';
import { meQuery } from '../lib/places';
import { usePref } from '../lib/prefs';
import { useListSort, viewsOptions } from '../lib/views';
import { isFiltered, sameAsView, viewFilters, viewSearch } from '../lib/filters';
import { sameSeries, type LibrarySearch } from '../lib/library-search';
import { Dialog } from './Dialog';
import { MenuButton } from './Menu';
import { useSnack } from './Snackbar';

/** The view that the address names, once it is known. Nothing when it was deleted elsewhere. */
export function useViewedView(): SavedView | undefined {
  const id = libraryRoute.useSearch().saved;
  const views = useQuery({ ...viewsOptions, enabled: !!id }).data;
  return id ? views?.items.find((v) => v.id === id) : undefined;
}

/** Saves what is filtered, unless it is a saved view as it stands. */
export function SaveViewButton() {
  const search = libraryRoute.useSearch();
  const view = useViewedView();
  const { sort } = useListSort();
  const [open, setOpen] = useState(false);
  const changed = view && (!sameAsView(search, view) || (view.sort && view.sort !== sort));
  if (search.add || search.q || (view ? !changed : !isFiltered(search))) return null;
  return (
    <>
      <button type="button" className="btn btn-sm btn-text" onClick={() => setOpen(true)}>
        <Bookmark size={18} strokeWidth={1.75} aria-hidden /> Save view
      </button>
      {open && (
        <SaveViewDialog name={view?.name ?? ''} sort={sort} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function NameDialog({
  title,
  action,
  initial,
  onSubmit,
  onClose,
}: {
  title: string;
  action: string;
  initial: string;
  /** `replace`: they were told the name is taken, and said to take it over */
  onSubmit: (name: string, replace: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string>();
  /** The name they may take over */
  const [taken, setTaken] = useState(false);
  const [busy, setBusy] = useState(false);
  const form = useId();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError('Give the view a name.');
    setBusy(true);
    try {
      await onSubmit(name.trim(), taken);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setTaken(err instanceof ApiError && err.code === 'name_taken' && action === 'Save');
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form={form} className="btn btn-primary" disabled={busy}>
            {taken ? 'Replace it' : action}
          </button>
        </>
      }
    >
      <form id={form} className="field" onSubmit={(e) => void submit(e)}>
        <label htmlFor={`${form}-name`}>Name</label>
        <input
          id={`${form}-name`}
          className="input"
          value={name}
          maxLength={VIEW_NAME_MAX}
          onChange={(e) => (setName(e.target.value), setError(undefined), setTaken(false))}
          aria-invalid={!!error}
          aria-describedby={`${form}-about`}
          placeholder="Audiobooks to share"
        />
        <p
          id={`${form}-about`}
          className={error ? 'err' : 'text-caption text-text-muted'}
          role="status"
        >
          {error ?? 'Only you see your views.'}
        </p>
      </form>
    </Dialog>
  );
}

function SaveViewDialog({
  name,
  sort,
  onClose,
}: {
  name: string;
  sort: BookSort;
  onClose: () => void;
}) {
  const search = libraryRoute.useSearch();
  const navigate = useNavigate({ from: '/' });
  const qc = useQueryClient();
  const say = useSnack();
  // Saving over the view one is in needs no second question.
  const own = useViewedView();
  return (
    <NameDialog
      title="Save view"
      action="Save"
      initial={name}
      onClose={onClose}
      onSubmit={async (to, replace) => {
        const saved = await api.saveView({
          name: to,
          filters: viewFilters(search),
          sort,
          ...(replace || to.toLocaleLowerCase() === own?.name.toLocaleLowerCase()
            ? { replace: true }
            : {}),
        });
        await qc.invalidateQueries({ queryKey: qk.views });
        say(`Saved “${saved.name}”.`);
        // (The order is the view's own now.)
        void navigate({
          search: (s) => ({ ...s, saved: saved.id, sort: undefined }),
          replace: true,
        });
      }}
    />
  );
}

/**
 * Above the books of a saved view: its name, and what can be done with it. When what it looks at has gone, it says
 * so, and offers to delete the view.
 */
export function SavedViewBar() {
  const view = useViewedView();
  const me = useQuery(meQuery).data?.user.id;
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves });
  const home = useQuery(libraryHomeOptions);
  const authors = useQuery({
    queryKey: qk.authors,
    queryFn: api.authors,
    enabled: !!view?.filters.author,
  });
  const allSeries = useQuery({
    queryKey: qk.series,
    queryFn: api.series,
    enabled: !!view?.filters.series,
  });
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const say = useSnack();
  if (!view) return null;
  const { shelf, author, series, addedBy } = view.filters;
  const known = (q: { data?: unknown; isFetching: boolean }) => !!q.data && !q.isFetching;
  const gone =
    shelf && known(shelves) && !allShelves(shelves.data).some((s) => s.id === shelf)
      ? 'The shelf this view looks at has been deleted.'
      : author && known(authors) && !authors.data!.items.some((a) => a.id === author)
        ? 'There are no books by this view’s author any more.'
        : series &&
            known(allSeries) &&
            !allSeries.data!.items.some((s) => sameSeries(s.name, series))
          ? 'There are no books in this view’s series any more.'
          : addedBy &&
              addedBy !== me &&
              known(home) &&
              !home.data!.sharing?.some((p) => p.id === addedBy)
            ? 'The person this view looks for shares no books here any more.'
            : undefined;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <Bookmark size={20} strokeWidth={1.75} className="flex-none text-text-muted" aria-hidden />
        <h2 className="min-w-0 truncate text-title">
          <span className="sr-only">View: </span>
          {view.name}
        </h2>
        <MenuButton label="More for this view" icon={<Ellipsis size={22} />} align="left">
          {(close) => (
            <>
              <button role="menuitem" type="button" onClick={() => (close(), setRenaming(true))}>
                <Pencil size={20} strokeWidth={1.75} /> Rename
              </button>
              <div className="divider !my-1" />
              <button
                role="menuitem"
                type="button"
                className="danger"
                onClick={() => (close(), setDeleting(true))}
              >
                <Trash2 size={20} strokeWidth={1.75} /> Delete view
              </button>
            </>
          )}
        </MenuButton>
      </div>
      {gone && (
        <p className="card flex flex-wrap items-center justify-between gap-2 p-4" role="status">
          <span>{gone}</span>
          <button type="button" className="btn btn-sm" onClick={() => setDeleting(true)}>
            Delete view
          </button>
        </p>
      )}
      {renaming && (
        <NameDialog
          title="Rename view"
          action="Rename"
          initial={view.name}
          onClose={() => setRenaming(false)}
          onSubmit={async (name) => {
            await api.renameView(view.id, name);
            await qc.invalidateQueries({ queryKey: qk.views });
            say(`Renamed to “${name}”.`);
          }}
        />
      )}
      <Dialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete this view?"
        footer={
          <>
            <span className="flex-1" />
            <button type="button" className="btn" onClick={() => setDeleting(false)}>
              Keep it
            </button>
            <button
              type="button"
              className="btn btn-danger-outline"
              onClick={async () => {
                try {
                  await api.deleteView(view.id);
                } catch (e) {
                  // (Deleted on another device meanwhile: that is what was asked for.)
                  if (!(e instanceof ApiError && e.status === 404)) return say(errorMessage(e));
                }
                setDeleting(false);
                await navigate({ to: '/', search: { add: undefined } });
                await qc.invalidateQueries({ queryKey: qk.views });
                say(`Deleted the view “${view.name}”.`);
              }}
            >
              Delete
            </button>
          </>
        }
      >
        <p className="muted">Only the view goes. The books stay as they are.</p>
      </Dialog>
    </div>
  );
}

/** The views, under the libraries. */
export function ViewsNav({ onNavigate }: { onNavigate?: () => void }) {
  const views = useQuery(viewsOptions).data?.items;
  // (Also on pages outside the library, where the address says nothing of a view.)
  const current = useRouterState({
    select: (s) =>
      s.location.pathname === '/' ? (s.location.search as LibrarySearch).saved : undefined,
  });
  const [folded, setFolded] = usePref('nav.views', false);
  const list = useId();
  if (!views?.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <h2>
        <button
          type="button"
          className="nav-heading"
          aria-expanded={!folded}
          aria-controls={list}
          onClick={() => setFolded(!folded)}
        >
          <ChevronDown
            size={18}
            className={`flex-none text-text-muted transition-transform ${folded ? '-rotate-90' : ''}`}
            aria-hidden
          />
          <span className="min-w-0 flex-1 truncate">Views</span>
        </button>
      </h2>
      <ul id={list} className="flex flex-col gap-1">
        {views
          .filter((v) => !folded || v.id === current)
          .map((view) => (
            <li key={view.id}>
              <Link
                to="/"
                search={viewSearch(view)}
                className="navlink navlink-sub"
                title={view.name}
                activeOptions={{ exact: true, includeSearch: true }}
                {...(current === view.id
                  ? { 'data-status': 'active', 'aria-current': 'page' as const }
                  : {})}
                onClick={onNavigate}
              >
                <span className="truncate">{view.name}</span>
              </Link>
            </li>
          ))}
      </ul>
    </div>
  );
}
