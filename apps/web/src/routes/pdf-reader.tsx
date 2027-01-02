import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ChevronDown, ChevronLeft, List, Minus, Plus, Search, Undo2, ZoomIn } from 'lucide-react';
import {
  createPdfReader,
  parsePlace,
  pdfKey,
  type PdfFit,
  type PdfPictures,
  type PdfProblem,
  type PdfReaderHandle,
  type PdfRelocateEvent,
  type PdfSelectionEvent,
  type PdfTocItem,
  type PdfZoomEvent,
} from '@carrel/reader/pdf';
import type { ReaderLocator, ReaderTheme } from '@carrel/reader';
import type { Progress } from '@carrel/shared';
import { usePref } from '../lib/prefs';
import { useIsDark } from '../lib/theme';
import { setStatusBarColor } from '../lib/ios';
import { pct } from '../lib/format';
import { useSavePlace } from '../lib/save-place';
import { useReadingAwake } from '../lib/awake';
import { Spinner, Switch } from '../components/ui';
import { barButton, Drawer, PALETTE, ThemeChoice, type Pal } from '../components/reader-parts';
import { BookSearch } from '../components/BookSearch';
import { ContentsTabs, useBookmarks, type BookmarkPlace } from '../components/Bookmarks';
import { useHighlights, useSelection } from '../components/Highlights';

type Panel = null | 'contents' | 'view' | 'search';

export default function PdfReaderView({
  editionId,
  bookId,
  bookTitle,
  fileUrl,
  fileName,
  start,
  visiting,
  savedPlace,
}: {
  editionId: string;
  bookId?: string;
  bookTitle: string;
  fileUrl: string;
  fileName: string;
  /** Where to open. A function when the saved place is still being looked up. */
  start: ReaderLocator | null | (() => Promise<ReaderLocator | null>);
  /** `start` is a link to somewhere in the book, not the saved place. */
  visiting: boolean;
  savedPlace: Progress | null;
}) {
  const navigate = useNavigate();
  const isDark = useIsDark();
  const [themePref, setThemePref] = usePref<ReaderTheme | null>('reader.theme', null);
  const theme: ReaderTheme = themePref ?? (isDark ? 'dark' : 'light');
  const [fit, setFit] = usePref<PdfFit | null>('reader.pdf.fit', null);
  const [pictures, setPictures] = usePref<PdfPictures>('reader.pdf.pictures', 'keep');
  const pal = PALETTE[theme];
  useEffect(() => {
    setStatusBarColor(pal.bg);
    return () => setStatusBarColor();
  }, [pal.bg, isDark]);
  useEffect(() => {
    document.documentElement.classList.add('reader-open');
    return () => document.documentElement.classList.remove('reader-open');
  }, []);

  const awake = useReadingAwake();

  const host = useRef<HTMLDivElement>(null);
  const readerRef = useRef<PdfReaderHandle | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<{ kind: PdfProblem; message: string } | null>(null);
  const [loc, setLoc] = useState<PdfRelocateEvent | null>(null);
  const [toc, setToc] = useState<PdfTocItem[] | null>(null);
  const [zoom, setZoom] = useState<PdfZoomEvent | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  /** Where to go back to, after a link in the PDF, a search hit or a link to this place in it. */
  const [wayBack, setWayBack] = useState<{ href: string; label: string } | null>(null);
  const { saveNow, begin, placed } = useSavePlace(editionId, bookId, () =>
    readerRef.current?.flush(),
  );

  // (A PDF's label is its page, which says enough.)
  const marks = useBookmarks(editionId, (b) => [b.label]);
  const places = useRef(marks.places);
  places.current = marks.places;
  useEffect(() => readerRef.current?.setBookmarks(marks.places), [marks.places]);
  const highlights = useHighlights(editionId, readerRef, ready);
  const highlightsRef = useRef(highlights);
  highlightsRef.current = highlights;
  useEffect(() => readerRef.current?.setHighlights(highlights.drawn), [highlights.drawn]);
  const selection = useSelection<PdfSelectionEvent>(highlights, readerRef);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    setReady(false);
    setProblem(null);
    setToc(null);
    begin(visiting);
    const r = createPdfReader(el, {
      bookUrl: fileUrl,
      assetsUrl: '/reader/',
      start: Promise.resolve(typeof start === 'function' ? start() : start),
      theme,
      pictures,
      ...(fit ? { fit } : {}),
      onRelocate(e) {
        awake.touched();
        setLoc(e);
        placed({ ...e, chapterLabel: `Page ${e.page}` });
      },
      onToc: setToc,
      onBookmarks: marks.setHere,
      onSelect: selection.onSelect,
      onHighlight: (id) => {
        const { list, edit } = highlightsRef.current;
        edit(list.find((h) => h.id === id) ?? null);
      },
      onZoom: setZoom,
      onFollow: (from) =>
        setWayBack({ href: from.locator.href, label: `Back to page ${from.page}` }),
      onDownload: () => {
        const a = document.createElement('a');
        a.href = fileUrl;
        a.download = fileName;
        a.click();
      },
      onReady: () => setReady(true),
      onError: (e) => {
        setPanel(null);
        setProblem({ kind: e.problem, message: e.message });
      },
    });
    r.setBookmarks(places.current);
    r.setHighlights(highlightsRef.current.drawn);
    readerRef.current = r;
    (window as unknown as { __carrelReader: PdfReaderHandle }).__carrelReader = r;
    return () => {
      r.destroy();
      readerRef.current = null;
    };
    // Only opened again for another file, or when asked to. The settings are applied below.
  }, [fileUrl, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  // The saved place can come later than the page the link leads to.
  const offered = useRef(false);
  useEffect(() => {
    const { href } = savedPlace?.locator ?? {};
    if (!visiting || !ready || !href || offered.current) return;
    offered.current = true;
    const label = `Back to your place${savedPlace?.label ? ` · ${savedPlace.label}` : ''}`;
    // (Not instead of the way back from a link they have followed meanwhile.)
    setWayBack((now) => now ?? { href, label });
  }, [ready, savedPlace, visiting]);

  useEffect(() => readerRef.current?.setTheme(theme), [theme]);
  useEffect(() => readerRef.current?.setPictures(pictures), [pictures]);

  const chooseFit = (next: PdfFit) => {
    setFit(next);
    readerRef.current?.setFit(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const r = readerRef.current;
      if (!r || !ready || e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setPanel('search');
        return;
      }
      if (e.key === 'Escape' && panel) {
        setPanel(null);
        return;
      }
      const t = e.target as HTMLElement;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
      if (t.closest('[role="dialog"]') && !e.ctrlKey && !e.metaKey) return;
      if (t.closest('button, a, select') && (e.key === ' ' || e.key === 'Enter')) return;
      if (pdfKey(r, e)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel, ready]);

  const back = () => {
    void saveNow(false);
    if (bookId) void navigate({ to: '/books/$bookId', params: { bookId } });
    else void navigate({ to: '/', search: {} });
  };

  const icon = { color: pal.ink };
  const chapter = loc?.chapterTitle;
  return (
    <div
      className="safe-x flex h-dvh flex-col"
      style={{
        background: pal.bg,
        color: pal.ink,
        colorScheme: theme === 'dark' ? 'dark' : 'light',
      }}
      data-reader-theme={theme}
    >
      <header
        className="relative z-10 flex h-[calc(64px+var(--safe-top))] flex-none items-center gap-1 px-1 pt-[var(--safe-top)] sm:px-2"
        style={{ borderBottom: `1px solid ${pal.border}` }}
      >
        <button
          type="button"
          className="iconbtn"
          style={icon}
          onClick={back}
          aria-label="Back to book"
        >
          <ChevronLeft size={24} />
        </button>
        {problem ? (
          <p className="min-w-0 truncate px-2 text-body-strong">{bookTitle}</p>
        ) : (
          <>
            <button
              type="button"
              className="flex min-h-12 min-w-0 flex-1 flex-col items-start justify-center rounded-[12px] px-2 text-left hover:bg-[color-mix(in_srgb,currentColor_6%,transparent)] sm:flex-none sm:max-w-[min(560px,45vw)]"
              onClick={() => setPanel(panel === 'contents' ? null : 'contents')}
              aria-expanded={panel === 'contents'}
              aria-controls="reader-panel"
              data-testid="chapter-button"
            >
              <span className="w-full truncate text-body-strong">{bookTitle}</span>
              <span
                className="flex w-full items-center gap-1 text-caption"
                style={{ color: pal.muted }}
              >
                <span className="truncate">{chapter || (ready ? 'Contents' : 'Opening…')}</span>
                <ChevronDown size={16} className="flex-none" />
              </span>
            </button>
            <span className="hidden flex-1 sm:block" />
            <div className="hidden items-center sm:flex">
              <ZoomButtons pal={pal} zoom={zoom} reader={readerRef} disabled={!ready} />
            </div>
            {marks.button(ready && loc ? bookmarkPlace(loc) : null, pal)}
            <button
              type="button"
              className="iconbtn"
              style={barButton(pal, panel === 'contents')}
              aria-label="Contents"
              aria-pressed={panel === 'contents'}
              onClick={() => setPanel(panel === 'contents' ? null : 'contents')}
            >
              <List size={22} />
            </button>
            <button
              type="button"
              className="iconbtn"
              style={barButton(pal, panel === 'view')}
              aria-label="Page size and colour"
              aria-pressed={panel === 'view'}
              onClick={() => setPanel(panel === 'view' ? null : 'view')}
              data-testid="view-button"
            >
              <ZoomIn size={22} />
            </button>
            <button
              type="button"
              className="iconbtn"
              style={barButton(pal, panel === 'search')}
              aria-label="Search in book"
              aria-pressed={panel === 'search'}
              onClick={() => setPanel(panel === 'search' ? null : 'search')}
            >
              <Search size={22} />
            </button>
          </>
        )}
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          ref={host}
          // Beside the search panel: a match can be anywhere on a page.
          className={`absolute inset-0 ${panel === 'search' ? 'min-[900px]:right-[400px]' : ''}`}
          data-testid="reader-host"
          onPointerDownCapture={selection.onPointer}
        />
        {selection.bar(pal, host.current?.clientHeight ?? 0)}
        {!ready && !problem && (
          <div
            className="absolute inset-0 flex items-center justify-center"
            style={{ color: pal.muted }}
          >
            <Spinner label="Opening the book" />
          </div>
        )}
        {problem && (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6 text-center"
            role="alert"
          >
            <div className="flex max-w-[44ch] flex-col gap-1">
              <p className="text-heading">Can’t open this book</p>
              <p className="text-caption" style={{ color: pal.muted }}>
                {problem.message}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              {canDownload(problem.kind) && (
                <a className="btn btn-primary" href={fileUrl} download={fileName}>
                  Download
                </a>
              )}
              {(problem.kind === 'connection' || problem.kind === 'failed') && (
                <button
                  type="button"
                  className={problem.kind === 'failed' ? 'btn' : 'btn btn-primary'}
                  style={problem.kind === 'failed' ? icon : undefined}
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  Try again
                </button>
              )}
            </div>
          </div>
        )}
        {panel === 'view' && (
          <ViewPanel
            pal={pal}
            theme={theme}
            zoom={zoom}
            pictures={pictures}
            reader={readerRef}
            onFit={chooseFit}
            onTheme={setThemePref}
            onPictures={setPictures}
            onClose={() => setPanel(null)}
          />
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
                void readerRef.current?.goTo(hit.href, { highlight: true });
                if (window.innerWidth < 900) setPanel(null);
              }}
            />
          </Drawer>
        )}
        {panel === 'contents' && (
          <Drawer pal={pal} title={bookTitle} onClose={() => setPanel(null)}>
            <ContentsTabs
              marks={marks}
              highlights={highlights}
              pal={pal}
              label="Contents"
              onGo={(locator) => {
                setPanel(null);
                void readerRef.current?.goTo(locator);
              }}
            >
              <Contents
                pal={pal}
                toc={toc}
                loc={loc}
                onPage={(page) => {
                  setPanel(null);
                  void readerRef.current?.goToPage(page);
                }}
                onPick={(href) => {
                  setPanel(null);
                  void readerRef.current?.goTo(href);
                }}
              />
            </ContentsTabs>
          </Drawer>
        )}
      </div>

      {marks.dialog}
      {highlights.dialog}
      <style>{`:root{--snack-bottom:calc(${48 + selection.raise}px + var(--safe-bottom))}`}</style>
      <footer
        className="mb-[max(0px,calc(var(--safe-bottom)-12px))] flex h-10 flex-none items-center justify-between gap-4 px-4 text-[13px] leading-[18px] tabular sm:px-6"
        style={{ color: pal.muted }}
      >
        <span data-testid="reader-footer" aria-live="off">
          {loc && `Page ${loc.page} of ${loc.pageCount} · ${pct(loc.fraction)}% of book`}
        </span>
        {wayBack && (
          <button
            type="button"
            className="inline-flex min-w-0 items-center gap-1.5 rounded-full px-3 py-1 font-medium hover:bg-[color-mix(in_srgb,currentColor_8%,transparent)]"
            style={{ color: pal.ink }}
            onClick={() => {
              setWayBack(null);
              void readerRef.current?.goTo(wayBack.href);
            }}
          >
            <Undo2 size={16} className="flex-none" />
            <span className="truncate">{wayBack.label}</span>
          </button>
        )}
      </footer>
    </div>
  );
}

/** A bookmark is on the page being read, which needn't be the one at the top of the screen. */
const bookmarkPlace = ({ locator, fraction, page }: PdfRelocateEvent): BookmarkPlace => ({
  locator:
    parsePlace(locator.href)?.page === page ? locator : { ...locator, href: `#page=${page}` },
  fraction,
  label: `Page ${page}`,
});

/** The file is there, but this reader can't show it. */
const canDownload = (problem: PdfProblem) =>
  problem === 'password' ||
  problem === 'damaged' ||
  problem === 'too-large' ||
  problem === 'failed';

type ReaderRef = React.RefObject<PdfReaderHandle | null>;

function ZoomButtons({
  pal,
  zoom,
  reader,
  disabled,
  bordered,
}: {
  pal: Pal;
  zoom: PdfZoomEvent | null;
  reader: ReaderRef;
  disabled?: boolean;
  bordered?: boolean;
}) {
  const style = { color: pal.ink, ...(bordered && { border: `1px solid ${pal.border}` }) };
  return (
    <>
      <button
        type="button"
        className="iconbtn"
        style={style}
        aria-label="Zoom out"
        disabled={disabled}
        onClick={() => reader.current?.zoomBy(0.8)}
      >
        <Minus size={20} />
      </button>
      <span
        className="min-w-12 flex-1 text-center text-caption tabular"
        style={{ color: pal.muted }}
        aria-live="polite"
        data-testid="zoom"
      >
        {zoom && !disabled ? `${zoom.percent}%` : ''}
      </span>
      <button
        type="button"
        className="iconbtn"
        style={style}
        aria-label="Zoom in"
        disabled={disabled}
        onClick={() => reader.current?.zoomBy(1.25)}
      >
        <Plus size={20} />
      </button>
    </>
  );
}

function ViewPanel({
  pal,
  theme,
  zoom,
  pictures,
  reader,
  onFit,
  onTheme,
  onPictures,
  onClose,
}: {
  pal: Pal;
  theme: ReaderTheme;
  zoom: PdfZoomEvent | null;
  pictures: PdfPictures;
  reader: ReaderRef;
  onFit: (fit: PdfFit) => void;
  onTheme: (theme: ReaderTheme) => void;
  onPictures: (pictures: PdfPictures) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const onDoc = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (!ref.current?.contains(target) && !target.closest('[data-testid="view-button"]'))
        close.current();
    };
    document.addEventListener('pointerdown', onDoc);
    return () => document.removeEventListener('pointerdown', onDoc);
  }, []);
  const fitted = zoom?.zoom === 1 ? zoom.fit : null;
  return (
    <div
      ref={ref}
      className="absolute top-2 right-2 z-30 w-[320px] max-w-[calc(100vw-16px)] rounded-[18px] p-5 shadow-[var(--shadow-sheet)]"
      style={{ background: pal.surface, border: `1px solid ${pal.border}`, color: pal.ink }}
      role="dialog"
      aria-label="Page size and colour"
    >
      <p className="text-group-label" style={{ color: pal.muted }}>
        Page size
      </p>
      <div className="mt-2 flex items-center gap-2">
        <ZoomButtons pal={pal} zoom={zoom} reader={reader} bordered />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {(['width', 'page'] as const).map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={fitted === f}
            onClick={() => onFit(f)}
            className="h-12 rounded-[12px] text-caption font-medium"
            style={{
              boxShadow:
                fitted === f ? '0 0 0 2px var(--color-primary)' : `inset 0 0 0 1px ${pal.border}`,
            }}
          >
            {f === 'width' ? 'Fit width' : 'Fit page'}
          </button>
        ))}
      </div>
      <ThemeChoice pal={pal} theme={theme} label="Page colour" className="mt-5" onTheme={onTheme} />
      {theme === 'dark' && (
        <div className="mt-4 flex min-h-12 items-center justify-between gap-4">
          <p className="text-body">Invert images</p>
          <Switch
            label="Invert images"
            checked={pictures === 'invert'}
            onChange={(on) => onPictures(on ? 'invert' : 'keep')}
          />
        </div>
      )}
    </div>
  );
}

function Contents({
  pal,
  toc,
  loc,
  onPage,
  onPick,
}: {
  pal: Pal;
  toc: PdfTocItem[] | null;
  loc: PdfRelocateEvent | null;
  onPage: (page: number) => void;
  onPick: (href: string) => void;
}) {
  const [page, setPage] = useState('');
  const current = useMemo(() => {
    let at = -1;
    toc?.forEach((item, i) => {
      if (loc && item.page !== undefined && item.page <= loc.page) at = i;
    });
    return at;
  }, [toc, loc]);
  const go = (e: FormEvent) => {
    e.preventDefault();
    const n = Number.parseInt(page, 10);
    if (loc && n >= 1) onPage(Math.min(n, loc.pageCount));
  };
  return (
    <>
      {loc && (
        <form className="flex items-center gap-3 px-5 pb-3" onSubmit={go}>
          <label className="flex min-w-0 flex-1 items-center gap-3 text-body">
            <span className="flex-none">Go to page</span>
            <input
              className="h-12 w-20 rounded-[12px] bg-transparent px-3 text-body tabular outline-none focus-visible:shadow-[0_0_0_2px_var(--color-primary)]"
              style={{ border: `1px solid ${pal.border}` }}
              inputMode="numeric"
              enterKeyHint="go"
              autoComplete="off"
              placeholder={String(loc.page)}
              value={page}
              onChange={(e) => setPage(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            <span className="text-caption tabular" style={{ color: pal.muted }}>
              of {loc.pageCount}
            </span>
          </label>
          <button type="submit" className="btn" style={{ color: pal.ink }} disabled={!page}>
            Go
          </button>
        </form>
      )}
      {!toc ? (
        <p className="px-5 text-caption" style={{ color: pal.muted }}>
          Loading…
        </p>
      ) : !toc.length ? (
        <p className="px-5 text-caption" style={{ color: pal.muted }}>
          No contents.
        </p>
      ) : (
        <ol className="flex flex-col">
          {toc.map((t, i) => {
            const on = i === current;
            return (
              <li key={t.href}>
                <button
                  type="button"
                  className="flex min-h-12 w-full items-center gap-3 py-2 pr-5 text-left hover:bg-[color-mix(in_srgb,currentColor_6%,transparent)]"
                  style={{
                    paddingLeft: 20 + Math.min(6, t.level) * 16,
                    color: on ? 'var(--color-primary)' : pal.ink,
                    fontWeight: on ? 600 : 400,
                  }}
                  aria-current={on ? 'true' : undefined}
                  onClick={() => onPick(t.href)}
                >
                  <span className="min-w-0 flex-1">{t.label}</span>
                  {t.page !== undefined && (
                    <span
                      className="flex-none text-caption tabular"
                      style={{ color: pal.muted }}
                      aria-label={`page ${t.page}`}
                    >
                      {t.page}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}
