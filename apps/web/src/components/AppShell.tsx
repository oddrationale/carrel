import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Layers, Settings as SettingsIcon } from 'lucide-react';
import { api, qk } from '../lib/api';
import { LibraryGlyph, Wordmark } from './icons';
import { MiniPlayer } from '../audio/MiniPlayer';
import { useAudio } from '../audio/engine';
import { LibrarianPanel } from '../librarian/context';

function useCounts() {
  const summary = useQuery({
    queryKey: qk.studySummary,
    queryFn: api.studySummary,
    staleTime: 30_000,
  });
  const home = useQuery({ queryKey: qk.home, queryFn: api.libraryHome });
  const shelves = useQuery({ queryKey: qk.shelves, queryFn: api.shelves });
  return {
    due: summary.data?.due ?? 0,
    needs: home.data?.needsLookCount ?? 0,
    shelves: shelves.data?.items ?? [],
  };
}

function SideNav() {
  const { due, needs, shelves } = useCounts();
  const me = useQuery({ queryKey: qk.me, queryFn: api.me });
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });
  const path = useRouterState({ select: (s) => s.location.pathname });
  const shelfActive = path === '/' ? (search.shelf as string | undefined) : undefined;
  return (
    <aside
      className="sticky top-0 hidden h-dvh w-[248px] flex-none flex-col gap-6 overflow-y-auto border-r border-border bg-surface px-4 py-6 lg:flex dark:bg-[#141417]"
      aria-label="Main"
    >
      <Link
        to="/"
        search={{}}
        className="flex items-center rounded-[10px] px-3 py-1"
        aria-label="Carrel, go to Library"
      >
        <Wordmark size={26} />
      </Link>
      <nav className="flex flex-col gap-1">
        <Link
          to="/"
          search={{}}
          className="navlink"
          activeOptions={{ exact: true, includeSearch: false }}
          {...(path.startsWith('/books/') ? { 'data-status': 'active' } : {})}
        >
          <LibraryGlyph size={20} />
          Library
        </Link>
        <Link to="/study" className="navlink" activeOptions={{ exact: false }}>
          <Layers size={20} strokeWidth={1.75} />
          Study
          {due > 0 && <span className="count">{due} due</span>}
        </Link>
        <Link to="/settings" className="navlink">
          <SettingsIcon size={20} strokeWidth={1.75} />
          Settings
          {needs > 0 && (
            <span className="count" aria-label={`${needs} need a look`}>
              <span className="tag tag-warn">{needs}</span>
            </span>
          )}
        </Link>
      </nav>
      {shelves.length > 0 && (
        <nav className="flex flex-col gap-1" aria-label="Shelves">
          <Link
            to="/"
            search={{ view: 'shelves' }}
            className="px-3 pb-1 text-label text-text-muted hover:text-text"
          >
            Shelves
          </Link>
          {shelves.slice(0, 12).map((s) => (
            <Link
              key={s.id}
              to="/"
              search={{ shelf: s.id }}
              className="navlink !min-h-10 !text-[14px]"
              aria-current={shelfActive === s.id ? 'page' : undefined}
              activeOptions={{ includeSearch: true, exact: true }}
              activeProps={{}}
              data-status={shelfActive === s.id ? 'active' : undefined}
            >
              <span className="truncate">{s.name}</span>
              <span className="count">{s.bookCount}</span>
            </Link>
          ))}
        </nav>
      )}
      <div className="mt-auto px-3 text-caption text-text-muted">
        {me.data?.user && (
          <>
            <p className="truncate text-text">{me.data.user.name}</p>
            <p className="truncate">{me.data.user.email}</p>
          </>
        )}
      </div>
    </aside>
  );
}

function BottomNav() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const onBook = path.startsWith('/books/');
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-30 grid h-20 grid-cols-3 border-t border-border bg-surface pt-3 pb-4 lg:hidden"
      aria-label="Main"
      style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}
    >
      <Link
        to="/"
        search={{}}
        className="tab"
        activeOptions={{ exact: true, includeSearch: false }}
        {...(onBook ? { 'data-status': 'active' } : {})}
      >
        <span className="pill">
          <LibraryGlyph size={22} />
        </span>
        Library
      </Link>
      <Link to="/study" className="tab">
        <span className="pill">
          <Layers size={22} strokeWidth={1.75} />
        </span>
        Study
      </Link>
      <Link to="/settings" className="tab">
        <span className="pill">
          <SettingsIcon size={22} strokeWidth={1.75} />
        </span>
        Settings
      </Link>
    </nav>
  );
}

export function AppShell() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const a = useAudio();
  // Mini player: Library, Study, Settings, the deck and Sources. Not on the book page (it has its own row).
  const onBook = path.startsWith('/books/');
  const showMini = !!a.editionId && !onBook;
  const bottomPad = showMini ? 'pb-[180px] lg:pb-[112px]' : 'pb-[104px] lg:pb-10';
  return (
    <div className="flex min-h-dvh">
      {/* On :root, so the snackbar (rendered outside the shell) sits above the nav bar and the mini player. */}
      <style>{`:root{--nav-h:80px;--mini-h:76px;--snack-bottom:${showMini ? 'calc(var(--mini-h) + var(--nav-h) + 16px)' : 'calc(var(--nav-h) + 16px)'}}@media (min-width:1024px){:root{--nav-h:0px;--mini-h:84px}}`}</style>
      <a
        href="#main"
        className="sr-only-focusable fixed top-2 left-2 z-[70] rounded-md bg-surface px-3 py-2 shadow"
      >
        Skip to content
      </a>
      <SideNav />
      <div className="relative min-w-0 flex-1">
        <main
          id="main"
          className={`mx-auto w-full max-w-[1200px] px-4 pt-4 sm:px-6 lg:px-10 lg:pt-8 ${bottomPad}`}
          tabIndex={-1}
        >
          <Outlet />
        </main>
        {showMini && <MiniPlayer />}
      </div>
      <LibrarianPanel />
      <BottomNav />
    </div>
  );
}
