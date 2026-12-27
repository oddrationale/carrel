import { lazy, Suspense } from 'react';
import { LIBRARY_NAMES } from '@carrel/shared';
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Layers, Settings as SettingsIcon, X } from 'lucide-react';
import { api, qk } from '../lib/api';
import { LibraryGlyph, Wordmark } from './icons';
import { HelpedNote } from './HelpedNote';
import { LibraryNav } from './LibraryNav';
import { useLibraries, usePlace } from '../lib/libraries';
import { MiniPlayer } from '../audio/MiniPlayer';
import { useAudio } from '../audio/engine';
import { meQuery } from '../lib/places';
import { readLeft, resume } from '../lib/where-left';
import { setAsking, useAskBeside, useAsking, useOwnAgent } from '../lib/ask';

const AskCarrel = lazy(() => import('./AskCarrel'));

function useCounts() {
  const summary = useQuery({
    queryKey: qk.studySummary,
    queryFn: api.studySummary,
    staleTime: 30_000,
  });
  const home = useQuery({ queryKey: qk.home, queryFn: api.libraryHome });
  return { due: summary.data?.due ?? 0, needs: home.data?.needsLookCount ?? 0 };
}

function SideNav() {
  const { due, needs } = useCounts();
  const me = useQuery(meQuery);
  const libraries = useLibraries();
  const place = usePlace(libraries);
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
          activeOptions={{ exact: true, includeSearch: true }}
          {...(place?.kind === 'all'
            ? { 'data-status': 'active', 'aria-current': 'page' as const }
            : {})}
        >
          <LibraryGlyph size={20} />
          {LIBRARY_NAMES.all}
        </Link>
      </nav>
      {/* Only the libraries scroll, so Study and Settings stay in reach beside any number of shelves. */}
      <div className="-mx-4 flex min-h-[160px] flex-1 flex-col overflow-y-auto px-4">
        <nav className="flex flex-col gap-4 empty:hidden" aria-label="Libraries and shelves">
          <LibraryNav />
        </nav>
      </div>
      <nav className="flex flex-col gap-1">
        <Link to="/study" className="navlink" activeOptions={{ exact: false }}>
          <Layers size={20} strokeWidth={1.75} />
          Study
          {due > 0 && <span className="count">{due} due</span>}
        </Link>
        <Link to="/settings" className="navlink">
          <SettingsIcon size={20} strokeWidth={1.75} />
          Settings
          {needs > 0 && (
            <span className="count" aria-label={`${needs} need attention`}>
              <span className="tag tag-warn">{needs}</span>
            </span>
          )}
        </Link>
      </nav>
      <div className="px-3 text-caption text-text-muted">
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
  const person = useQuery(meQuery).data?.user.id;
  const navigate = useNavigate();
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
        // From elsewhere, back to where one was in the library. From the library itself, to all of it.
        onClick={(e) => {
          if (path === '/' || e.metaKey || e.ctrlKey || e.shiftKey || !person) return;
          const left = readLeft(person);
          if (!left) return;
          e.preventDefault();
          resume(left);
          void navigate({ to: '/', search: left.search });
        }}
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

/** The chat beside the page, on a wide window. */
function AskPanel() {
  const close = () => {
    setAsking({ open: false });
    // (The library has two: one shows, as the window is wide or not.)
    const buttons = document.querySelectorAll<HTMLElement>('[data-testid="ask-button"]');
    [...buttons].find((b) => b.checkVisibility())?.focus();
  };
  return (
    <aside
      className="sticky top-0 flex h-dvh w-[var(--ask-w)] flex-none flex-col border-l border-border bg-surface pt-[var(--safe-top)]"
      aria-label="Ask Carrel"
    >
      <Suspense>
        <AskCarrel
          heading="h2"
          after={
            <button type="button" className="iconbtn" aria-label="Close" onClick={close}>
              <X size={22} />
            </button>
          }
        />
      </Suspense>
    </aside>
  );
}

export function AppShell() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const a = useAudio();
  // Mini player: Library, Study, Settings, the deck and Sources. Not on the book page (it has its own row).
  const onBook = path.startsWith('/books/');
  const showMini = !!a.editionId && !onBook;
  const beside = useAskBeside();
  const { open } = useAsking();
  const agent = useOwnAgent();
  const asks = open && beside && !!agent?.on;
  const bottomPad = showMini
    ? 'pb-[calc(var(--nav-h)+100px)] lg:pb-[calc(112px+var(--safe-bottom))]'
    : 'pb-[calc(var(--nav-h)+24px)] lg:pb-[calc(40px+var(--safe-bottom))]';
  return (
    <div className="safe-x flex min-h-dvh">
      {/* On :root, so the snackbar (rendered outside the shell) sits above the nav bar and the mini player. */}
      <style>{`:root{--ask-w:${asks ? 400 : 0}px;--nav-h:calc(64px + max(16px, var(--safe-bottom)));--mini-h:76px;--snack-bottom:${showMini ? 'calc(var(--mini-h) + var(--nav-h) + 16px)' : 'calc(var(--nav-h) + 16px)'}}@media (min-width:1024px){:root{--nav-h:0px;--mini-h:calc(84px + var(--safe-bottom))}}`}</style>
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
      {asks && <AskPanel />}
      <BottomNav />
    </div>
  );
}
