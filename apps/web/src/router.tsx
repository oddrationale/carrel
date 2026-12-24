import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
} from '@tanstack/react-router';
import type { MeResponse } from '@carrel/shared';
import { api, ApiError, qk, queryClient, routeApi } from './lib/api';
import { askMe, mark, signedIn } from './lib/places';
import { prepareLibraryHome } from './lib/library-queries';
import { AppShell } from './components/AppShell';
import { AuthedLayout } from './components/AuthedLayout';
import { NotFound, RouteError } from './components/RouteError';

const CodePage = lazyRouteComponent(() => import('./routes/auth'), 'CodePage');
const LoginPage = lazyRouteComponent(() => import('./routes/auth'), 'LoginPage');
const SetupPage = lazyRouteComponent(() => import('./routes/auth'), 'SetupPage');
const LibraryPage = lazyRouteComponent(() => import('./routes/library'), 'LibraryPage');
const BookPage = lazyRouteComponent(() => import('./routes/book'), 'BookPage');
const ReaderPage = lazyRouteComponent(() => import('./routes/reader'), 'ReaderPage');
const ListenPage = lazyRouteComponent(() => import('./routes/listen'), 'ListenPage');
const StudyPage = lazyRouteComponent(() => import('./routes/study'), 'StudyPage');
const DeckPage = lazyRouteComponent(() => import('./routes/deck'), 'DeckPage');
const ReviewPage = lazyRouteComponent(() => import('./routes/review'), 'ReviewPage');
const SettingsPage = lazyRouteComponent(() => import('./routes/settings'), 'SettingsPage');
const SourcesPage = lazyRouteComponent(() => import('./routes/sources'), 'SourcesPage');
const ConnectionsPage = lazyRouteComponent(() => import('./routes/connections'), 'ConnectionsPage');
const DevicesPage = lazyRouteComponent(() => import('./routes/devices'), 'DevicesPage');
const ConnectPage = lazyRouteComponent(() => import('./routes/connect'), 'ConnectPage');
const TrashPage = lazyRouteComponent(() => import('./routes/trash'), 'TrashPage');
const NotesPage = lazyRouteComponent(() => import('./routes/notes'), 'NotesPage');
const BackupsPage = lazyRouteComponent(() => import('./routes/backups'), 'BackupsPage');
const InvitePage = lazyRouteComponent(() => import('./routes/invite'), 'InvitePage');
const WelcomePage = lazyRouteComponent(() => import('./routes/invite'), 'WelcomePage');
const PeoplePage = lazyRouteComponent(() => import('./routes/people'), 'PeoplePage');

const str = (v: unknown) => (typeof v === 'string' && v.length ? v : undefined);
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

const rootRoute = createRootRoute({
  component: () => <Outlet />,
  notFoundComponent: NotFound,
  errorComponent: RouteError,
});

export const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'login',
  validateSearch: (s: Record<string, unknown>) => ({ redirect: str(s.redirect) }),
  beforeLoad: async () => {
    const st = await queryClient
      .fetchQuery({ queryKey: qk.status, queryFn: api.status, staleTime: 5_000 })
      .catch(() => null);
    if (st?.setupNeeded) throw redirect({ to: '/setup' });
  },
  component: LoginPage,
});

export const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'setup',
  beforeLoad: async () => {
    const st = await queryClient
      .fetchQuery({ queryKey: qk.status, queryFn: api.status, staleTime: 0 })
      .catch(() => null);
    if (st && !st.setupNeeded) throw redirect({ to: '/login', search: { redirect: undefined } });
  },
  component: SetupPage,
});

/** Where a one-time link opens (`/code#…`). Nothing is sent, so nothing is used up, until its button is pressed. */
export const codeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'code',
  validateSearch: (s: Record<string, unknown>): { redirect?: string } => ({
    redirect: str(s.redirect),
  }),
  component: CodePage,
});

/** Where an invitation opens (`/invite#…`), or its code is typed. Here too nothing is used up by opening it. */
export const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'invite',
  component: InvitePage,
});

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'authed',
  beforeLoad: async ({ location, preload }) => {
    const home = !preload && location.pathname === '/' && !location.searchStr;
    const asked = mark();
    const warmHome = home ? prepareLibraryHome(!queryClient.getQueryData(qk.me)) : undefined;
    if (home) void LibraryPage.preload?.();
    try {
      const me = await queryClient.ensureQueryData({
        queryKey: qk.me,
        queryFn: () => askMe(routeApi.me),
        staleTime: 5 * 60_000,
      });
      if (!me) throw new ApiError(401, 'unauthorized', 'Sign in');
      // (What was asked for early was for whoever was signed in then.)
      const same = mark() === asked;
      signedIn(me.user.id);
      if (same && queryClient.getQueryData(qk.me) === me) warmHome?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        const st = await api.status().catch(() => null);
        if (st?.setupNeeded) throw redirect({ to: '/setup' });
        throw redirect({
          to: '/login',
          search: { redirect: location.href === '/' ? undefined : location.href },
        });
      }
      throw e;
    }
  },
  component: AuthedLayout,
});

const shellRoute = createRoute({
  getParentRoute: () => authedRoute,
  id: 'shell',
  component: AppShell,
});

/** (The server refuses these to everyone else. This is so that an old link doesn't open an empty page.) */
function onlyForWhoRunsIt() {
  const me = queryClient.getQueryData<MeResponse>(qk.me);
  if ((me?.user.role ?? 'owner') !== 'owner') throw redirect({ to: '/settings' });
}

export type LibrarySearch = {
  q?: string;
  view?: 'authors' | 'shelves';
  author?: string;
  shelf?: string;
  /** Only one's own books, or only shared ones, and then perhaps only one person's */
  whose?: 'mine' | 'shared';
  by?: string;
};
export const libraryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  validateSearch: (s: Record<string, unknown>): LibrarySearch => ({
    q: str(s.q),
    view: s.view === 'authors' || s.view === 'shelves' ? s.view : undefined,
    author: str(s.author),
    shelf: str(s.shelf),
    whose: s.whose === 'mine' || s.whose === 'shared' ? s.whose : undefined,
    by: s.whose === 'shared' ? str(s.by) : undefined,
  }),
  component: LibraryPage,
});

export const bookRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'books/$bookId',
  component: BookPage,
});
export const notesRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'books/$bookId/notes/$itemId',
  validateSearch: (s: Record<string, unknown>): { v?: number } => ({ v: num(s.v) }),
  component: NotesPage,
});
export const studyRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'study',
  component: StudyPage,
});
export const deckRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'study/decks/$deckId',
  component: DeckPage,
});
export const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'settings',
  component: SettingsPage,
});
export const sourcesRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'settings/sources',
  component: SourcesPage,
});
export const connectionsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'settings/connections',
  component: ConnectionsPage,
});
export const devicesRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'settings/devices',
  component: DevicesPage,
});
export const trashRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'settings/trash',
  component: TrashPage,
});
export const backupsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'settings/backups',
  beforeLoad: onlyForWhoRunsIt,
  component: BackupsPage,
});

export const peopleRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: 'settings/people',
  beforeLoad: onlyForWhoRunsIt,
  component: PeoplePage,
});

export type ReaderSearch = {
  href?: string;
  q?: string;
  cfi?: string;
  fraction?: number;
  along?: 1;
};
export const readerRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: 'read/$editionId',
  validateSearch: (s: Record<string, unknown>): ReaderSearch => ({
    href: str(s.href),
    q: str(s.q),
    cfi: str(s.cfi),
    fraction: num(s.fraction),
    along: s.along === 1 || s.along === '1' ? 1 : undefined,
  }),
  component: ReaderPage,
});
export const listenRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: 'listen/$editionId',
  validateSearch: (s: Record<string, unknown>): { at?: number } => ({ at: num(s.at) }),
  component: ListenPage,
});
export const reviewRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: 'study/review',
  validateSearch: (s: Record<string, unknown>): { deckId?: string } => ({ deckId: str(s.deckId) }),
  component: ReviewPage,
});

/** For someone who just accepted an invitation: getting Carrel on their own device. */
export const welcomeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: 'welcome',
  component: WelcomePage,
});

/** The approval page for apps that sign in with OAuth; /oauth/authorize sends people here. */
export const connectRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: 'connect',
  validateSearch: (s: Record<string, unknown>): { request?: string } => ({
    request: str(s.request),
  }),
  component: ConnectPage,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  setupRoute,
  codeRoute,
  inviteRoute,
  authedRoute.addChildren([
    shellRoute.addChildren([
      libraryRoute,
      bookRoute,
      notesRoute,
      studyRoute,
      deckRoute,
      settingsRoute,
      sourcesRoute,
      connectionsRoute,
      devicesRoute,
      trashRoute,
      backupsRoute,
      peopleRoute,
    ]),
    readerRoute,
    listenRoute,
    reviewRoute,
    connectRoute,
    welcomeRoute,
  ]),
]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
  defaultPendingMinMs: 0,
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
