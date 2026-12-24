import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Layers, Settings as SettingsIcon } from 'lucide-react';
import type { Shelf, ShelvesResponse } from '@carrel/shared';
import { api, qk } from '../lib/api';
import { LibraryGlyph, Wordmark } from './icons';
import { HelpedNote } from './HelpedNote';
import { SharedMark } from './SharedMark';
import { MiniPlayer } from '../audio/MiniPlayer';
import { useAudio } from '../audio/engine';
import { meQuery } from '../lib/places';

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
    shelves: firstShelves(shelves.data),
  };
}

/** A dozen to go to quickly: one's own, and a few shared ones even when there are many of those. */
function firstShelves(all: ShelvesResponse | undefined): Shelf[] {
  const shared = all?.shared ?? [];
  const own = (all?.items ?? []).slice(0, 12 - Math.min(shared.length, 4));
  return [...own, ...shared.slice(0, 12 - own.length)];
}

function SideNav() {
  const { due, needs, shelves } = useCounts();
  const me = useQuery(meQuery);
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });
  const path = useRouterState({ select: (s) => s.location.pathname });
  const shelfActive = path === '/' ? (search.shelf as string | undefined) : undefined;
  return (
    <aside
      className="sticky top-0 hidden h-dvh w-[248px] flex-none flex-col gap-6 overflow-y-auto border-r border-border bg-surface px-4 pt-[calc(24px+var(--safe-top))] pb-[calc(24px+var(--safe-bottom))] lg:flex dark:bg-[#141417]"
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
              {s.shared && <SharedMark />}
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
      className="safe-x fixed inset-x-0 bottom-0 z-30 grid h-[var(--nav-h)] grid-cols-3 border-t border-border bg-surface pt-3 pb-[max(16px,var(--safe-bottom))] lg:hidden"
      aria-label="Main"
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
  const bottomPad = showMini
    ? 'pb-[calc(var(--nav-h)+100px)] lg:pb-[calc(112px+var(--safe-bottom))]'
    : 'pb-[calc(var(--nav-h)+24px)] lg:pb-[calc(40px+var(--safe-bottom))]';
  return (
    <div className="safe-x flex min-h-dvh">
      {/* On :root, so the snackbar (rendered outside the shell) sits above the nav bar and the mini player. */}
      <style>{`:root{--nav-h:calc(64px + max(16px, var(--safe-bottom)));--mini-h:76px;--snack-bottom:${showMini ? 'calc(var(--mini-h) + var(--nav-h) + 16px)' : 'calc(var(--nav-h) + 16px)'}}@media (min-width:1024px){:root{--nav-h:0px;--mini-h:calc(84px + var(--safe-bottom))}}`}</style>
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
          className={`mx-auto w-full max-w-[1200px] px-4 pt-[calc(16px+var(--safe-top))] sm:px-6 lg:px-10 lg:pt-[calc(32px+var(--safe-top))] ${bottomPad}`}
          tabIndex={-1}
        >
          <HelpedNote />
          <Outlet />
        </main>
        {showMini && <MiniPlayer />}
      </div>
      <BottomNav />
    </div>
  );
}
