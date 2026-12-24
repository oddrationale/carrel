import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronLeft,
  Headphones,
  List,
  Minus,
  Plus,
  Search,
  X,
  CornerDownLeft,
  Undo2,
} from 'lucide-react';
import {
  createReader,
  type ReaderFlow,
  type ReaderHandle,
  type ReaderTheme,
  type ReaderTocItem,
  type RelocateEvent,
  type SearchHit,
} from '@carrel/reader';
import { readOnFrom, type BookDetail, type Progress } from '@carrel/shared';
import { api, ApiError, errorMessage, qk } from '../lib/api';
import { readerRoute, type ReaderSearch } from '../router';
import { usePref } from '../lib/prefs';
import { useIsDark } from '../lib/theme';
import { isIOS, setStatusBarColor } from '../lib/ios';
import { pct, plural } from '../lib/format';
import { Spinner } from '../components/ui';
import { ReadAlongBar, useReadAlong } from '../audio/ReadAlong';
import { useAudio } from '../audio/engine';
import { useSnack } from '../components/Snackbar';

const PALETTE: Record<
  ReaderTheme,
  { bg: string; ink: string; muted: string; border: string; tonal: string; surface: string }
> = {
  light: {
    bg: '#fafaf9',
    ink: '#1c1c1a',
    muted: '#62625d',
    border: '#e4e4e0',
    tonal: '#e3f1ec',
    surface: '#ffffff',
  },
  sepia: {
    bg: '#f4ecd8',
    ink: '#4a3b2a',
    muted: '#7a6a55',
    border: '#e2d6bb',
    tonal: '#e8dfc6',
    surface: '#faf4e6',
  },
  dark: {
    bg: '#111113',
    ink: '#ededec',
    muted: '#a1a1a6',
    border: '#2c2c31',
    tonal: '#16302a',
    surface: '#1b1b1f',
  },
};
const SIZES = [14, 16, 18, 20, 22, 24, 26, 28];

type Panel = null | 'toc' | 'search' | 'text';

function progressOptions(editionId: string) {
  return {
    queryKey: qk.progress(editionId),
    queryFn: () =>
      api.progress(editionId).catch((err: unknown) => {
        if (err instanceof ApiError && err.isNotFound && err.code !== 'server_too_old') return null;
        throw err;
      }),
    staleTime: 0,
    gcTime: 0,
  };
}

function linkedPlace({ cfi, href, fraction }: ReaderSearch) {
  return cfi || href || fraction != null ? { cfi, href, fraction } : undefined;
}

function fromBookCache(qc: QueryClient, editionId: string) {
  for (const [key, book] of qc.getQueriesData<BookDetail>({ queryKey: ['library', 'book'] })) {
    const edition = book?.editions.find((e) => e.id === editionId);
    const state = qc.getQueryState(key);
    if (
      book &&
      edition &&
      state &&
      !state.isInvalidated &&
      Date.now() - state.dataUpdatedAt < 15_000
    )
      return { ...edition, bookId: book.id };
  }
}

export function ReaderPage() {
  const { editionId } = useParams({ from: '/authed/read/$editionId' });
  const search = readerRoute.useSearch();
  const qc = useQueryClient();
  const edition = useQuery({
    queryKey: qk.edition(editionId),
    queryFn: () => api.edition(editionId),
    initialData: () => fromBookCache(qc, editionId),
  });
  const bookId = edition.data?.bookId;
  const book = useQuery({
    queryKey: qk.book(bookId ?? ''),
    queryFn: () => api.book(bookId!),
    enabled: !!bookId,
  });
  // The saved place is read once per open (fresh), so a reload restores exactly where we left off.
  const saved = useQuery({
    ...progressOptions(editionId),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const placeFailed = !linkedPlace(search) && saved.isLoadingError;
  if (edition.isLoadingError || placeFailed) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-title">This book couldn’t be opened</p>
        <p className="muted">
          {placeFailed ? 'Your saved place couldn’t be loaded.' : errorMessage(edition.error)}
        </p>
        {placeFailed && (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void saved.refetch()}
            disabled={saved.isFetching}
          >
            Try again
          </button>
        )}
        <Link to="/" search={{}} className={placeFailed ? 'btn' : 'btn btn-primary'}>
          Go to Library
        </Link>
      </div>
    );
  }
  if (!edition.data) return <ReaderFrame loading />;
  const file =
    edition.data.files.find((f) => /epub/.test(f.mime) || f.name.toLowerCase().endsWith('.epub')) ??
    edition.data.files[0];
  return (
    <ReaderView
      key={editionId}
      editionId={editionId}
      bookId={bookId}
      bookTitle={book.data?.title ?? edition.data.title}
      book={book.data}
      fileUrl={file.url}
      saved={saved.data ?? null}
      waitingForPlace={saved.isPending}
      search={search}
    />
  );
}

function ReaderFrame({ loading }: { loading?: boolean }) {
  return (
    <div className="flex h-dvh items-center justify-center bg-bg text-text-muted">
      {loading && <Spinner label="Opening the book" />}
    </div>
  );
}

function ReaderView({
  editionId,
  bookId,
  bookTitle,
  book,
  fileUrl,
  saved,
  waitingForPlace,
  search,
}: {
  editionId: string;
  bookId?: string;
  bookTitle: string;
  book?: BookDetail;
  fileUrl: string;
  saved: Progress | null;
  waitingForPlace: boolean;
  search: ReaderSearch;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const isDark = useIsDark();
  const [themePref, setThemePref] = usePref<ReaderTheme | null>('reader.theme', null);
  const theme: ReaderTheme = themePref ?? (isDark ? 'dark' : 'light');
  const [fontSize, setFontSize] = usePref<number>('reader.fontSize', 18);
  const [flow, setFlow] = usePref<ReaderFlow>('reader.flow', 'scrolled');
  const pal = PALETTE[theme];
  useEffect(() => {
    setStatusBarColor(pal.bg);
    return () => setStatusBarColor();
  }, [pal.bg, isDark]);
  // The book scrolls inside the page; on iOS the page itself would bounce along with it.
  useEffect(() => {
    document.documentElement.classList.add('reader-open');
    return () => document.documentElement.classList.remove('reader-open');
  }, []);

  const host = useRef<HTMLDivElement>(null);
  const readerRef = useRef<ReaderHandle | null>(null);
  const [ready, setReady] = useState(false);
  /** The book has pages of its own (a picture book, a comic): settings for text don't apply. */
  const [fixed, setFixed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loc, setLoc] = useState<RelocateEvent | null>(null);
  const [toc, setToc] = useState<ReaderTocItem[]>([]);
  const [panel, setPanel] = useState<Panel>(null);
  const [fromHit, setFromHit] = useState(false);
  const [selection, setSelection] = useState<{ cfi: string; href: string } | null>(null);
  /** "Listen from here" is being pressed. iOS takes the selection away as soon as something else is touched. */
  const pressing = useRef(false);
  const selectionGone = useRef(false);
  const say = useSnack();

  // ---- read-along ---------------------------------------------------------------------------
  // This ebook's read-along pair: the one with the audiobook already playing, else the book's
  // chosen pair, else any pair for this ebook.
  const playing = useAudio().editionId;
  const readAlong = useMemo(() => {
    const pairs = (book?.readAlongs ?? []).filter((r) => r.ebookEditionId === editionId);
    const chosen =
      book?.readAlong && book.readAlong.ebookEditionId === editionId ? book.readAlong : null;
    return pairs.find((r) => r.audioEditionId === playing) ?? chosen ?? pairs[0] ?? null;
  }, [book, editionId, playing]);
  const along = useReadAlong({
    reader: readerRef,
    ready,
    readAlong,
    book,
    currentHref: loc?.locator.href,
  });
  const seekRef = useRef(along.seekToSpan);
  seekRef.current = along.seekToSpan;
  const autoAlong = useRef(search.along === 1);
  useEffect(() => {
    if (ready && readAlong && autoAlong.current) {
      autoAlong.current = false;
      void along.start({ fromAudio: true });
    }
  }, [ready, readAlong]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (along.state.error) say(along.state.error);
  }, [along.state.error, say]);

  // ---- progress saving ----------------------------------------------------------------------
  const latest = useRef<RelocateEvent | null>(null);
  const saveAfter = useRef(0);
  const dirty = useRef(false);
  const saveTimer = useRef<number | undefined>(undefined);

  const bodyFor = useCallback(
    (e: RelocateEvent) => ({
      locator: {
        editionId,
        cfi: e.locator.cfi,
        href: e.locator.href,
        fraction: e.locator.fraction,
      },
      fraction: Math.max(0, Math.min(1, e.fraction)),
      label: e.chapterLabel || '',
      clientUpdatedAt: new Date().toISOString(),
      device: 'Web',
    }),
    [editionId],
  );

  const saveNow = useCallback(
    async (keepalive = false) => {
      const e = latest.current;
      if (!e || !dirty.current) return;
      dirty.current = false;
      window.clearTimeout(saveTimer.current);
      const body = bodyFor(e);
      try {
        if (keepalive) {
          await fetch(`/api/v1/progress/${encodeURIComponent(editionId)}`, {
            method: 'PUT',
            credentials: 'include',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          });
        } else {
          await api.putProgress(editionId, body);
          if (bookId) void qc.invalidateQueries({ queryKey: qk.book(bookId) });
          void qc.invalidateQueries({ queryKey: qk.home });
        }
      } catch {
        dirty.current = true;
      }
    },
    [bodyFor, bookId, editionId, qc],
  );

  useEffect(() => {
    const onHide = () => void saveNow(true);
    const onVis = () => document.visibilityState === 'hidden' && void saveNow(true);
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVis);
      void saveNow(false);
    };
  }, [saveNow]);

  // ---- open the book ------------------------------------------------------------------------
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const hit = search.href && search.q ? { href: search.href, q: search.q } : null;
    const target = hit ? { href: hit.href } : linkedPlace(search);
    const start =
      target ??
      (waitingForPlace
        ? qc
            .fetchQuery({ ...progressOptions(editionId), staleTime: Infinity })
            .then((progress) => progress?.locator ?? null)
        : (saved?.locator ?? null));
    // A search hit or citation is a visit: the saved place stays until they read on from it.
    let visiting = !!target;
    let visited: number | null = null;
    saveAfter.current = target ? Number.POSITIVE_INFINITY : 0;
    setFromHit(!!hit);
    const r = createReader(el, {
      bookUrl: fileUrl,
      start,
      theme,
      fontSize,
      flow,
      onSelect: (e) => {
        selectionGone.current = !e;
        if (e || !pressing.current) setSelection(e && { cfi: e.cfi, href: e.href });
      },
      ...(isIOS && {
        // A quick double tap on the text zoomed the page in. Pinching still does.
        onSection: (doc: Document) => {
          doc.documentElement.style.touchAction = 'manipulation';
        },
        // Taps on the book don't reach the page around it, and the panel covers most of a phone.
        onTap: () => setPanel((p) => (p === 'text' ? null : p)),
      }),
      onRelocate(e) {
        latest.current = e;
        setLoc(e);
        if (visiting) {
          if (Date.now() < saveAfter.current || visited === null) visited = e.fraction;
          if (!readOnFrom(visited, e.fraction)) return;
          visiting = false;
        }
        if (Date.now() < saveAfter.current) return;
        dirty.current = true;
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => void saveNow(false), 1500);
      },
      onToc: (items) => setToc(items),
      onReadAlongSeek: ({ spanIndex }) => seekRef.current(spanIndex),
      onReady: ({ layout }) => {
        setFixed(layout === 'fixed');
        setReady(true);
      },
      onError: (err) => setError(err.message || 'The book couldn’t be opened.'),
    });
    readerRef.current = r;
    (window as unknown as { __carrelReader: ReaderHandle }).__carrelReader = r;
    r.ready
      .then(async () => {
        if (hit) {
          const found = await r.goToFirstMatch(hit.href, hit.q);
          (window as unknown as { __carrelLastMatch: boolean }).__carrelLastMatch = found;
          window.setTimeout(() => {
            saveAfter.current = Date.now();
          }, 1200);
        } else if (target) saveAfter.current = Date.now();
      })
      .catch((err: Error) => setError(err?.message || 'The book couldn’t be opened.'));
    return () => {
      r.destroy();
      readerRef.current = null;
    };
    // Only re-open for a different book/target; theme and size are applied live below.
  }, [fileUrl, search.href, search.q, search.cfi, search.fraction]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => readerRef.current?.setTheme(theme), [theme]);
  useEffect(() => readerRef.current?.setFontSize(fontSize), [fontSize]);
  useEffect(() => readerRef.current?.setFlow(flow), [flow]);

  // ---- keyboard -----------------------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const r = readerRef.current;
      if (!r) return;
      const t = e.target as HTMLElement;
      const typing =
        t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t.isContentEditable;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setPanel('search');
        return;
      }
      if (e.key === 'Escape' && panel) {
        setPanel(null);
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (t.closest('button, a, [role="dialog"], select') && (e.key === ' ' || e.key === 'Enter'))
        return;
      if (e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) {
        e.preventDefault();
        void r.scroll(1, 'page');
      } else if (e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) {
        e.preventDefault();
        void r.scroll(-1, 'page');
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        void r.scroll(1, 'line');
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        void r.scroll(-1, 'line');
      } else if (e.key === 'ArrowRight')
        void (r.flow === 'paginated' ? r.turn('right') : r.nextSection());
      else if (e.key === 'ArrowLeft')
        void (r.flow === 'paginated' ? r.turn('left') : r.prevSection());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel]);

  /** Let go of "Listen from here", perhaps without pressing it. */
  const released = () => {
    if (!pressing.current) return;
    pressing.current = false;
    if (selectionGone.current) setSelection(null);
  };

  const back = () => {
    void saveNow(false);
    if (bookId) void navigate({ to: '/books/$bookId', params: { bookId } });
    else void navigate({ to: '/', search: {} });
  };

  /** The player over the reader: coming back goes on reading along. */
  const openPlayer = async () => {
    if (!readAlong) return;
    await saveNow(false);
    await navigate({
      to: '/read/$editionId',
      params: { editionId },
      search: { along: 1 },
      replace: true,
    });
    await navigate({ to: '/listen/$editionId', params: { editionId: readAlong.audioEditionId } });
  };

  const footer = loc
    ? `${pct(loc.fraction)}% of book${loc.minutesLeftInChapter != null ? ` · ${loc.minutesLeftInChapter <= 1 ? 'Less than a minute' : `About ${loc.minutesLeftInChapter} min`} left in chapter` : ''}`
    : '';

  return (
    <div
      className="safe-x flex h-dvh flex-col"
      style={
        {
          background: pal.bg,
          color: pal.ink,
          colorScheme: theme === 'dark' ? 'dark' : 'light',
        } as React.CSSProperties
      }
      data-reader-theme={theme}
    >
      <header
        className="relative z-10 flex h-[calc(64px+var(--safe-top))] flex-none items-center gap-1 px-1 pt-[var(--safe-top)] sm:px-2"
        style={{ borderBottom: `1px solid ${pal.border}` }}
      >
        <button
          type="button"
          className="iconbtn"
          style={{ color: pal.ink }}
          onClick={back}
          aria-label="Back to the book"
        >
          <ChevronLeft size={24} />
        </button>
        <button
          type="button"
          className="flex min-h-12 min-w-0 flex-1 flex-col items-start justify-center rounded-[12px] px-2 text-left hover:bg-[color-mix(in_srgb,currentColor_6%,transparent)] sm:flex-none sm:max-w-[min(560px,60vw)]"
          onClick={() => setPanel(panel === 'toc' ? null : 'toc')}
          aria-expanded={panel === 'toc'}
          aria-controls="reader-panel"
          data-testid="chapter-button"
        >
          <span className="w-full truncate text-body-strong">{bookTitle}</span>
          <span
            className="flex w-full items-center gap-1 text-caption"
            style={{ color: pal.muted }}
          >
            <span className="truncate">
              {loc?.chapterLabel || (ready ? 'Chapters' : 'Opening…')}
            </span>
            <ChevronDown size={16} className="flex-none" />
          </span>
        </button>
        <span className="hidden flex-1 sm:block" />
        {readAlong && (
          <button
            type="button"
            className="iconbtn"
            style={
              along.state.on
                ? { color: 'var(--color-primary)', background: pal.tonal }
                : { color: pal.ink }
            }
            aria-label="Read along with the audiobook"
            aria-pressed={along.state.on}
            onClick={() => (along.state.on ? along.stop() : void along.start())}
            disabled={!ready}
            data-testid="along-button"
          >
            <Headphones size={22} />
          </button>
        )}
        <button
          type="button"
          className={`iconbtn ${readAlong ? 'max-sm:!hidden' : ''}`}
          style={{ color: pal.ink }}
          aria-label="Chapters"
          aria-pressed={panel === 'toc'}
          onClick={() => setPanel(panel === 'toc' ? null : 'toc')}
        >
          <List size={22} />
        </button>
        <button
          type="button"
          className="iconbtn text-[17px] font-semibold"
          style={{ color: pal.ink }}
          aria-label="Text size and page colour"
          aria-pressed={panel === 'text'}
          onClick={() => setPanel(panel === 'text' ? null : 'text')}
          data-testid="aa-button"
        >
          Aa
        </button>
        <button
          type="button"
          className="iconbtn"
          style={{ color: pal.ink }}
          aria-label="Search in book"
          aria-pressed={panel === 'search'}
          onClick={() => setPanel(panel === 'search' ? null : 'search')}
        >
          <Search size={22} />
        </button>
      </header>

      <div className="relative min-h-0 flex-1">
        <div ref={host} className="absolute inset-0" data-testid="reader-host" />
        {!ready && !error && (
          <div
            className="absolute inset-0 flex items-center justify-center"
            style={{ color: pal.muted }}
          >
            <Spinner label="Opening the book" />
          </div>
        )}
        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="text-heading">This book couldn’t be opened</p>
            <p className="text-caption" style={{ color: pal.muted }}>
              {error}
            </p>
          </div>
        )}
        {selection && readAlong && !along.state.loading && (
          <button
            type="button"
            className="btn btn-primary absolute bottom-4 left-1/2 z-10 -translate-x-1/2 shadow-[var(--shadow-sheet)]"
            // Pressing it mustn't take the selection away first.
            onPointerDown={(e) => {
              e.preventDefault();
              // (A mouse can let go somewhere else, and we would never hear of it.)
              pressing.current = isIOS && e.pointerType !== 'mouse';
            }}
            onPointerUp={() => window.setTimeout(released, 400)}
            onPointerCancel={released}
            onClick={() => {
              const at = selection;
              pressing.current = false;
              readerRef.current?.clearSelection();
              setSelection(null);
              void along.start({ at });
            }}
            data-testid="listen-from-here"
          >
            <Headphones size={20} strokeWidth={1.75} /> Listen from here
          </button>
        )}
        {panel === 'text' && (
          <TextPanel
            pal={pal}
            theme={theme}
            fontSize={fontSize}
            flow={flow}
            fixed={fixed}
            onFlow={(f) => setFlow(f)}
            onTheme={(t) => setThemePref(t)}
            onSize={(s) => setFontSize(s)}
            onClose={() => setPanel(null)}
          />
        )}
        {panel === 'toc' && (
          <Drawer pal={pal} title="Chapters" onClose={() => setPanel(null)}>
            <TocList
              toc={toc}
              pal={pal}
              current={loc}
              onPick={(href) => {
                setPanel(null);
                saveAfter.current = 0;
                void readerRef.current?.goTo(href);
              }}
            />
          </Drawer>
        )}
        {panel === 'search' && (
          <Drawer
            pal={pal}
            title="Search in book"
            onClose={() => (setPanel(null), readerRef.current?.clearHighlights())}
          >
            <BookSearch
              pal={pal}
              reader={readerRef.current}
              onPick={(hit) => {
                saveAfter.current = Number.POSITIVE_INFINITY;
                setFromHit(true);
                void readerRef.current?.goTo(hit.cfi, { highlight: true }).then(() => {
                  window.setTimeout(() => (saveAfter.current = Date.now()), 1200);
                });
                if (window.innerWidth < 900) setPanel(null);
              }}
            />
          </Drawer>
        )}
      </div>

      {along.state.on && <style>{`:root{--snack-bottom:calc(88px + var(--safe-bottom))}`}</style>}
      {along.state.on ? (
        <ReadAlongBar
          pal={pal}
          state={along.state}
          onToggle={along.toggle}
          onOpen={() => void openPlayer()}
          onClose={along.stop}
        />
      ) : (
        <footer
          // (The home indicator is a thin line: the text only has to clear that.)
          className="mb-[max(0px,calc(var(--safe-bottom)-12px))] flex h-10 flex-none items-center justify-between gap-4 px-4 text-[13px] leading-[18px] tabular sm:px-6"
          style={{ color: pal.muted }}
        >
          <span data-testid="reader-footer" aria-live="off">
            {footer}
          </span>
          {fromHit && saved?.locator?.cfi && (
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-medium hover:bg-[color-mix(in_srgb,currentColor_8%,transparent)]"
              style={{ color: pal.ink }}
              onClick={() => {
                setFromHit(false);
                saveAfter.current = 0;
                readerRef.current?.clearHighlights();
                void readerRef.current?.goTo({ cfi: saved.locator.cfi });
              }}
            >
              <Undo2 size={16} /> Back to your place{saved.label ? ` · ${saved.label}` : ''}
            </button>
          )}
        </footer>
      )}
    </div>
  );
}

type Pal = (typeof PALETTE)['light'];

function Drawer({
  pal,
  title,
  onClose,
  children,
}: {
  pal: Pal;
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>('input, [aria-current="true"], button');
    first?.focus();
  }, []);
  return (
    <>
      <div className="absolute inset-0 z-20 bg-black/20 md:hidden" onClick={onClose} aria-hidden />
      <aside
        ref={ref}
        id="reader-panel"
        className="absolute top-0 right-0 bottom-0 z-30 flex w-full max-w-[400px] flex-col shadow-[var(--shadow-sheet)]"
        style={{ background: pal.surface, borderLeft: `1px solid ${pal.border}`, color: pal.ink }}
        role="dialog"
        aria-label={title}
      >
        <div className="flex h-14 flex-none items-center justify-between pr-2 pl-5">
          <h2 className="text-heading">{title}</h2>
          <button
            type="button"
            className="iconbtn"
            style={{ color: pal.ink }}
            onClick={onClose}
            aria-label="Close"
          >
            <X size={22} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-4">{children}</div>
      </aside>
    </>
  );
}

function normHref(h: string | undefined) {
  return (h ?? '').split('#')[0];
}

function TocList({
  toc,
  pal,
  current,
  onPick,
}: {
  toc: ReaderTocItem[];
  pal: Pal;
  current: RelocateEvent | null;
  onPick: (href: string) => void;
}) {
  const curHref = normHref(current?.locator.href);
  // Current = last TOC item whose href matches the section (several items may share a file).
  const curIndex = useMemo(() => {
    let idx = -1;
    toc.forEach((t, i) => {
      if (
        normHref(t.href) === curHref ||
        normHref(t.href).endsWith('/' + curHref) ||
        curHref.endsWith(normHref(t.href))
      ) {
        if (idx === -1 || t.label === current?.chapterTitle) idx = i;
      }
    });
    return idx;
  }, [toc, curHref, current?.chapterTitle]);
  if (!toc.length)
    return (
      <p className="px-5 text-caption" style={{ color: pal.muted }}>
        This book has no table of contents.
      </p>
    );
  return (
    <ol className="flex flex-col">
      {toc.map((t, i) => {
        const on = i === curIndex;
        return (
          <li key={`${t.href}-${i}`}>
            <button
              type="button"
              className="flex min-h-12 w-full items-center gap-3 py-2 pr-5 text-left hover:bg-[color-mix(in_srgb,currentColor_6%,transparent)]"
              style={{
                paddingLeft: 20 + (t.level ?? 0) * 16,
                color: on ? 'var(--color-primary)' : pal.ink,
                fontWeight: on ? 600 : 400,
              }}
              aria-current={on ? 'true' : undefined}
              onClick={() => onPick(t.href)}
            >
              {on && (
                <span
                  className="-ml-3 h-6 w-[3px] flex-none rounded-[4px] bg-[var(--color-primary)]"
                  aria-hidden
                />
              )}
              <span className="min-w-0 flex-1">{t.label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function BookSearch({
  pal,
  reader,
  onPick,
}: {
  pal: Pal;
  reader: ReaderHandle | null;
  onPick: (h: SearchHit) => void;
}) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [state, setState] = useState<'idle' | 'running' | 'done'>('idle');
  const token = useRef(0);
  const run = async (query: string) => {
    const my = ++token.current;
    setHits([]);
    if (!reader || query.trim().length < 2) {
      setState('idle');
      return;
    }
    setState('running');
    const acc: SearchHit[] = [];
    try {
      for await (const h of reader.search(query.trim())) {
        if (my !== token.current) return;
        acc.push(h);
        if (acc.length % 20 === 0 || acc.length < 20) setHits([...acc]);
        if (acc.length >= 500) break;
      }
    } catch {
      /* cancelled */
    }
    if (my !== token.current) return;
    setHits([...acc]);
    setState('done');
  };
  useEffect(() => {
    const t = window.setTimeout(() => void run(q), 300);
    return () => window.clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex flex-col gap-2">
      <form
        className="px-4"
        onSubmit={(e) => {
          e.preventDefault();
          // Put the phone's keyboard away: it covers the results.
          if (isIOS) (document.activeElement as HTMLElement | null)?.blur();
          void run(q);
        }}
      >
        <div
          className="flex h-12 items-center gap-2 rounded-full px-4"
          style={{ background: `color-mix(in srgb, ${pal.ink} 7%, transparent)` }}
        >
          <Search size={18} style={{ color: pal.muted }} />
          <input
            className="min-w-0 flex-1 bg-transparent text-body outline-none"
            enterKeyHint="search"
            placeholder="Find words in this book"
            aria-label="Find words in this book"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {state === 'running' ? (
            <Spinner className="!h-4 !w-4" label="Searching" />
          ) : q ? (
            <CornerDownLeft size={16} style={{ color: pal.muted }} />
          ) : null}
        </div>
      </form>
      <p className="px-5 text-caption" style={{ color: pal.muted }} aria-live="polite">
        {state === 'idle'
          ? 'Type at least two letters.'
          : state === 'running'
            ? `Searching… ${hits.length ? plural(hits.length, 'result') : ''}`
            : hits.length
              ? plural(hits.length, 'result')
              : `Nothing matches “${q.trim()}”.`}
      </p>
      <ol>
        {hits.map((h, i) => (
          <li key={`${h.cfi}-${i}`}>
            {(i === 0 || hits[i - 1].chapterLabel !== h.chapterLabel) && (
              <p className="px-5 pt-3 pb-1 text-[13px] font-semibold" style={{ color: pal.muted }}>
                {h.chapterLabel}
              </p>
            )}
            <button
              type="button"
              className="block w-full px-5 py-2 text-left text-[15px] leading-[22px] hover:bg-[color-mix(in_srgb,currentColor_6%,transparent)]"
              onClick={() => onPick(h)}
            >
              {h.pre.trimStart()}
              <mark>{h.match}</mark>
              {h.post.trimEnd()}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

function TextPanel({
  pal,
  theme,
  fontSize,
  flow,
  fixed,
  onTheme,
  onSize,
  onFlow,
  onClose,
}: {
  pal: Pal;
  theme: ReaderTheme;
  fontSize: number;
  flow: ReaderFlow;
  fixed: boolean;
  onFlow: (f: ReaderFlow) => void;
  onTheme: (t: ReaderTheme) => void;
  onSize: (n: number) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const onDoc = (e: MouseEvent) => {
      if (
        !ref.current?.contains(e.target as Node) &&
        !(e.target as HTMLElement).closest('[data-testid="aa-button"]')
      )
        onClose();
    };
    // (iOS sends mouse events only for things it takes for buttons.)
    document.addEventListener('pointerdown', onDoc);
    return () => document.removeEventListener('pointerdown', onDoc);
  }, [onClose]);
  const i = Math.max(0, SIZES.indexOf(fontSize));
  const colourLabel = fixed ? 'Colour around the page' : 'Page colour';
  return (
    <div
      ref={ref}
      className="absolute top-2 right-2 z-30 w-[320px] max-w-[calc(100vw-16px)] rounded-[18px] p-5 shadow-[var(--shadow-sheet)]"
      style={{ background: pal.surface, border: `1px solid ${pal.border}`, color: pal.ink }}
      role="dialog"
      aria-label="Text size and page colour"
    >
      {!fixed && (
        <>
          <p className="text-group-label" style={{ color: pal.muted }}>
            Text size
          </p>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              className="iconbtn"
              style={{ color: pal.ink, border: `1px solid ${pal.border}` }}
              aria-label="Smaller text"
              disabled={i <= 0}
              onClick={() => onSize(SIZES[i - 1])}
            >
              <Minus size={20} />
            </button>
            <div className="flex-1 text-center font-reader" aria-live="polite">
              <span style={{ fontSize }}>Aa</span>
              <span className="ml-2 text-caption tabular" style={{ color: pal.muted }}>
                {fontSize}px
              </span>
            </div>
            <button
              type="button"
              className="iconbtn"
              style={{ color: pal.ink, border: `1px solid ${pal.border}` }}
              aria-label="Larger text"
              disabled={i >= SIZES.length - 1}
              onClick={() => onSize(SIZES[i + 1])}
            >
              <Plus size={20} />
            </button>
          </div>
          <p className="mt-5 text-group-label" style={{ color: pal.muted }}>
            Layout
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Layout">
            {(['scrolled', 'paginated'] as const).map((f) => (
              <button
                key={f}
                type="button"
                role="radio"
                aria-checked={flow === f}
                onClick={() => onFlow(f)}
                className="h-11 rounded-[12px] text-caption font-medium"
                style={{
                  boxShadow:
                    flow === f ? '0 0 0 2px var(--color-primary)' : `inset 0 0 0 1px ${pal.border}`,
                }}
              >
                {f === 'scrolled' ? 'Scroll' : 'Pages'}
              </button>
            ))}
          </div>
        </>
      )}
      <p className={`${fixed ? '' : 'mt-5 '}text-group-label`} style={{ color: pal.muted }}>
        {colourLabel}
      </p>
      <div className="mt-2 grid grid-cols-3 gap-2" role="radiogroup" aria-label={colourLabel}>
        {(['light', 'sepia', 'dark'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={theme === t}
            onClick={() => onTheme(t)}
            className="flex h-16 flex-col items-center justify-center gap-1 rounded-[12px] text-caption font-medium"
            style={{
              background: PALETTE[t].bg,
              color: PALETTE[t].ink,
              boxShadow:
                theme === t
                  ? '0 0 0 2px var(--color-primary)'
                  : `inset 0 0 0 1px ${PALETTE[t].border === pal.bg ? '#888' : PALETTE[t].border}`,
            }}
          >
            <span className="font-reader text-[18px] leading-6">Aa</span>
            {t === 'light' ? 'Light' : t === 'sepia' ? 'Sepia' : 'Dark'}
          </button>
        ))}
      </div>
    </div>
  );
}
