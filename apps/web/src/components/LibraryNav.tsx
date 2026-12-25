import { useCallback, useId } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import { type Shelf, LIBRARY_NAMES, type Place } from '@carrel/shared';
import { useLibraries, usePlace } from '../lib/libraries';
import { usePref } from '../lib/prefs';
import { plural } from '../lib/format';
import { ViewsNav } from './SavedViews';

type Group = 'mine' | 'shared' | 'shelves';

/** The shelves of a group that show until one asks for all of them: enough that both libraries are in sight. */
const SHOWN = 6;

/**
 * Each library with its shelves, or only the shelves when there is one library. In the sidebar, and on a phone
 * behind the library's name. A group folds, or opens to all of its shelves, and stays as it was left on this
 * device.
 */
export function LibraryNav({ onNavigate }: { onNavigate?: () => void }) {
  const libraries = useLibraries();
  const place = usePlace(libraries);
  const [folded, setFolded] = usePref<Partial<Record<Group, boolean>>>('nav.folded', {});
  const [opened, setOpened] = usePref<Partial<Record<Group, boolean>>>('nav.all', {});
  const props = (group: Group) => ({
    folded: !!folded[group],
    onToggle: () => setFolded({ ...folded, [group]: !folded[group] }),
    all: !!opened[group],
    onAll: () => setOpened({ ...opened, [group]: !opened[group] }),
    place,
    onNavigate,
  });

  if (!libraries.two)
    return (
      <>
        {libraries.own.length > 0 && (
          <NavGroup title="Shelves" shelves={libraries.own} {...props('shelves')} />
        )}
        <ViewsNav onNavigate={onNavigate} />
      </>
    );
  return (
    <>
      <NavGroup
        title={LIBRARY_NAMES.mine}
        library="mine"
        books={libraries.ownCount}
        shelves={libraries.own}
        {...props('mine')}
      />
      <NavGroup
        title={LIBRARY_NAMES.shared}
        library="shared"
        books={libraries.sharedCount}
        shelves={libraries.shared}
        {...props('shared')}
      />
      <ViewsNav onNavigate={onNavigate} />
    </>
  );
}

function NavGroup({
  title,
  library,
  books,
  shelves,
  folded,
  onToggle,
  all,
  onAll,
  place,
  onNavigate,
}: {
  title: string;
  /** Its name opens the library. Otherwise it only folds the shelves. */
  library?: 'mine' | 'shared';
  books?: number;
  shelves: Shelf[];
  folded: boolean;
  onToggle: () => void;
  all: boolean;
  onAll: () => void;
  place: Place | undefined;
  onNavigate?: () => void;
}) {
  const list = useId();
  // Among many shelves, or in the lower group, the place one is in may be scrolled out of sight.
  const reveal = useCallback((row: HTMLElement | null) => {
    row?.scrollIntoView({ block: 'nearest' });
  }, []);
  const current = (id: string) => place?.kind === 'shelf' && place.id === id;
  // (A row that opens the rest takes the room of a shelf, so it never stands for only one.)
  const long = shelves.length > SHOWN + 1;
  // The shelf one is on shows, folded or past the first ones.
  const shown = shelves.filter((s, i) => current(s.id) || (!folded && (all || !long || i < SHOWN)));
  const arrow = (
    <ChevronDown
      size={18}
      className={`flex-none text-text-muted transition-transform ${folded ? '-rotate-90' : ''}`}
      aria-hidden
    />
  );
  return (
    <div className="flex flex-col gap-1">
      {library ? (
        <h2 className="relative" ref={place?.kind === library ? reveal : undefined}>
          <NavRow
            className="nav-library"
            search={{ whose: library }}
            active={place?.kind === library}
            count={books}
            onNavigate={onNavigate}
          >
            <span className="truncate">{title}</span>
          </NavRow>
          {shelves.length > 0 && (
            <button
              type="button"
              className="nav-fold"
              aria-label={`Shelves in ${title}`}
              aria-expanded={!folded}
              aria-controls={list}
              onClick={onToggle}
            >
              {arrow}
            </button>
          )}
        </h2>
      ) : (
        <h2>
          <button
            type="button"
            className="nav-heading"
            aria-expanded={!folded}
            aria-controls={list}
            onClick={onToggle}
          >
            {arrow}
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {folded && (
              <span className="text-[13px] font-normal text-text-muted">
                {plural(shelves.length, 'shelf', 'shelves')}
              </span>
            )}
          </button>
        </h2>
      )}
      <ul id={list} className="flex flex-col gap-1 empty:hidden">
        {shown.map((s) => (
          <li key={s.id} ref={current(s.id) ? reveal : undefined}>
            <NavRow
              search={{ shelf: s.id }}
              active={current(s.id)}
              count={s.bookCount}
              onNavigate={onNavigate}
              title={s.name}
            >
              <span className="truncate">{s.name}</span>
            </NavRow>
          </li>
        ))}
        {long && !folded && (
          <li>
            <button
              type="button"
              className="navlink navlink-sub w-full"
              aria-expanded={all}
              aria-controls={list}
              onClick={onAll}
            >
              {all ? 'Show fewer' : `Show all ${shelves.length}`}
            </button>
          </li>
        )}
      </ul>
    </div>
  );
}

function NavRow({
  className = 'navlink-sub',
  search,
  active,
  count,
  title,
  onNavigate,
  children,
}: {
  className?: string;
  search: { whose?: 'mine' | 'shared'; shelf?: string };
  active: boolean;
  count?: number;
  title?: string;
  onNavigate?: () => void;
  children: React.ReactNode;
}) {
  return (
    <Link
      to="/"
      search={search}
      className={`navlink ${className}`}
      title={title}
      // (Which one is current is ours to say: a filter by person is still in the shared library.)
      activeOptions={{ exact: true, includeSearch: true }}
      {...(active ? { 'data-status': 'active', 'aria-current': 'page' as const } : {})}
      onClick={onNavigate}
    >
      {children}
      {count !== undefined && <span className="count">{count}</span>}
    </Link>
  );
}
