import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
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
  type SelectionEvent,
} from '@carrel/reader';
import type { BookDetail, Progress } from '@carrel/shared';
import { api, errorMessage, qk } from '../lib/api';
import { readerRoute, type ReaderSearch } from '../router';
import { usePref } from '../lib/prefs';
import { useIsDark } from '../lib/theme';
import { isIOS, setStatusBarColor } from '../lib/ios';
import { pct, plural } from '../lib/format';
import { Spinner } from '../components/ui';
import { ReadAlongBar, useReadAlong } from '../audio/ReadAlong';
import { useAudio, usePlayButton } from '../audio/engine';
import { useSnack } from '../components/Snackbar';
import { lookUpPlace } from '../lib/places';
import { useSavePlace } from '../lib/save-place';
import { useReadingAwake } from '../lib/awake';
import { barButton, Drawer, PALETTE, ThemeChoice, type Pal } from '../components/reader-parts';
import { ContentsTabs, useBookmarks } from '../components/Bookmarks';
import { SelectionBar, useHighlights } from '../components/Highlights';

/** Only fetched when a PDF is opened. */
const PdfReaderView = lazy(() => import('./pdf-reader'));

const SIZES = [14, 16, 18, 20, 22, 24, 26, 28];

type Panel = null | 'toc' | 'search' | 'text';

function progressOptions(editionId: string) {
  return {
    queryKey: qk.progress(editionId),
    queryFn: () => lookUpPlace(editionId),
    staleTime: 0,
    gcTime: 0,
  };
}

function linkedPlace({ cfi, href, fraction, para }: ReaderSearch) {
  return cfi || href || fraction != null ? { cfi, href, fraction, para } : undefined;
}

const isPdf = (mime: string, name: string) =>
  mime === 'application/pdf' || name.toLowerCase().endsWith('.pdf');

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
        <p className="text-title">Can’t open this book</p>
        <p className="muted">
          {placeFailed ? 'Can’t load your place.' : errorMessage(edition.error)}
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
  // Only looked up again when it wasn't there yet.
  const lookup = () =>
    qc
      .fetchQuery({ ...progressOptions(editionId), staleTime: Infinity })
      .then((progress) => progress?.locator ?? null);
  const pdf =
    edition.data.format === 'pdf' && edition.data.files.find((f) => isPdf(f.mime, f.name));
  if (pdf)
    return (
      <Suspense fallback={<ReaderFrame loading />}>
        <PdfReaderView
          key={editionId}
          editionId={editionId}
          bookId={bookId}
          bookTitle={book.data?.title ?? edition.data.title}
          fileUrl={pdf.url}
          fileName={pdf.name}
          start={linkedPlace(search) ?? (saved.isPending ? lookup : (saved.data?.locator ?? null))}
          visiting={!!linkedPlace(search)}
          savedPlace={saved.data ?? null}
        />
      </Suspense>
    );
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
  const [selection, setSelection] = useState<SelectionEvent | null>(null);
  /** The last thing that touched the text was a mouse: then the bar goes beside what they selected. */
  const mouse = useRef(window.matchMedia('(pointer: fine)').matches);
  /** The bar is being pressed. iOS takes the selection away as soon as something else is touched. */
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

  const voice = usePlayButton();
  const awake = useReadingAwake(along.state.on && voice.on);

  const { saveNow, begin, placed } = useSavePlace(editionId, bookId, () =>
    readerRef.current?.flush(),
  );

  const marks = useBookmarks(editionId);
  const places = useRef(marks.places);
  places.current = marks.places;
  useEffect(() => readerRef.current?.setBookmarks(marks.places), [marks.places]);
  const highlights = useHighlights(editionId);
  const highlightsRef = useRef(highlights);
  highlightsRef.current = highlights;
  useEffect(() => readerRef.current?.setHighlights(highlights.drawn), [highlights.drawn]);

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
    begin(!!target);
    setFromHit(!!hit);
    const r = createReader(el, {
      bookUrl: fileUrl,
      start,
      theme,
      fontSize,
      flow,
      onSelect: (e) => {
        selectionGone.current = !e;
        if (e || !pressing.current) setSelection(e);
      },
      onSection: (doc: Document) => {
        // Touches and keys in the book don't reach the page around it.
        awake.watch(doc);
        doc.addEventListener('pointerdown', (e) => (mouse.current = e.pointerType === 'mouse'));
        // A quick double tap on the text zoomed the page in. Pinching still does.
        if (isIOS) doc.documentElement.style.touchAction = 'manipulation';
      },
      ...(isIOS && {
        // Taps on the book don't reach the page around it, and the panel covers most of a phone.
        onTap: () => setPanel((p) => (p === 'text' ? null : p)),
      }),
      onRelocate(e) {
        awake.touched();
        setLoc(e);
        placed(e);
      },
      onToc: (items) => setToc(items),
      onBookmarks: marks.setHere,
      onHighlight: (id) => {
        const { list, edit } = highlightsRef.current;
        edit(list.find((h) => h.id === id) ?? null);
      },
      onReadAlongSeek: ({ spanIndex }) => seekRef.current(spanIndex),
      onReady: ({ layout }) => {
        setFixed(layout === 'fixed');
        setReady(true);
      },
      onError: (err) => setError(err.message || 'Can’t open this book.'),
    });
    r.setBookmarks(places.current);
    r.setHighlights(highlightsRef.current.drawn);
    readerRef.current = r;
    (window as unknown as { __carrelReader: ReaderHandle }).__carrelReader = r;
    r.ready
      .then(async () => {
        if (hit) {
          const found = await r.goToFirstMatch(hit.href, hit.q);
          (window as unknown as { __carrelLastMatch: boolean }).__carrelLastMatch = found;
        }
      })
      .catch((err: Error) => setError(err?.message || 'Can’t open this book.'));
    return () => {
      r.destroy();
      readerRef.current = null;
    };
    // Only re-open for a different book/target; theme and size are applied live below.
  }, [fileUrl, search.href, search.q, search.cfi, search.fraction, search.para]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => readerRef.current?.setTheme(theme), [theme]);
  useEffect(() => readerRef.current?.setFontSize(fontSize), [fontSize]);
  useEffect(() => readerRef.current?.setFlow(flow), [flow]);

  // ---- keyboard -----------------------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const r = readerRef.current;
      if (!r) return;
      if (e.defaultPrevented) return; // the panel's tabs took it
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

  const unselect = () => {
    pressing.current = false;
    readerRef.current?.clearSelection();
    setSelection(null);
  };
  /** Let go of the bar, perhaps without pressing anything. */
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

  const canListen = !!readAlong && !along.state.loading;
  const selected = selection?.highlight && { text: selection.text, highlight: selection.highlight };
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
          aria-label="Back to book"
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
        {marks.button(
          ready && loc
            ? { locator: loc.locator, fraction: loc.fraction, label: loc.chapterLabel }
            : null,
          pal,
        )}
        <button
          type="button"
          className={`iconbtn ${readAlong ? 'max-sm:!hidden' : ''}`}
          style={barButton(pal, panel === 'toc')}
          aria-label="Chapters"
          aria-pressed={panel === 'toc'}
          onClick={() => setPanel(panel === 'toc' ? null : 'toc')}
        >
          <List size={22} />
        </button>
        <button
          type="button"
          className="iconbtn text-[17px] font-semibold"
          style={barButton(pal, panel === 'text')}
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
          style={barButton(pal, panel === 'search')}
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
            <p className="text-heading">Can’t open this book</p>
            <p className="text-caption" style={{ color: pal.muted }}>
              {error}
            </p>
          </div>
        )}
        {selection && (selected || canListen) && (selection.at || !mouse.current) && (
          <SelectionBar
            at={selection.at}
            mouse={mouse.current}
            height={host.current?.clientHeight ?? 0}
            pal={pal}
            disabled={!highlights.canAdd}
            onColor={
              selected &&
              ((color) => void highlights.add(selected, color).then((saved) => saved && unselect()))
            }
            onNote={() => {
              if (selected) highlights.addNote(selected);
              unselect();
            }}
            onListen={
              canListen
                ? () => {
                    unselect();
                    void along.start({ at: { cfi: selection.cfi, href: selection.href } });
                  }
                : undefined
            }
            // Pressing it mustn't take the selection away first.
            onPointerDown={(e) => {
              e.preventDefault();
              // (A mouse can let go somewhere else, and we would never hear of it.)
              pressing.current = isIOS && e.pointerType !== 'mouse';
            }}
            onPointerUp={() => window.setTimeout(released, 400)}
            onPointerCancel={released}
          />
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
          <Drawer pal={pal} title={bookTitle} onClose={() => setPanel(null)}>
            <ContentsTabs
              marks={marks}
              highlights={highlights}
              pal={pal}
              label="Chapters"
              onGo={(locator) => {
                setPanel(null);
                void readerRef.current?.goTo(locator);
              }}
            >
              <TocList
                toc={toc}
                pal={pal}
                current={loc}
                onPick={(href) => {
                  setPanel(null);
                  void readerRef.current?.goTo(href);
                }}
              />
            </ContentsTabs>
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
                setFromHit(true);
                void readerRef.current?.goTo(hit.cfi, { highlight: true });
                if (window.innerWidth < 900) setPanel(null);
              }}
            />
          </Drawer>
        )}
      </div>

      {marks.dialog}
      {highlights.dialog}
      {/* (Messages stay clear of the line at the foot, and of the bars.) */}
      <style>{`:root{--snack-bottom:calc(${(along.state.on ? 88 : 48) + (selection && !mouse.current ? 80 : 0)}px + var(--safe-bottom))}`}</style>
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
        No chapters.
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
            placeholder="Search in book"
            aria-label="Search in book"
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
          ? 'Enter at least 2 letters.'
          : state === 'running'
            ? `Searching… ${hits.length ? plural(hits.length, 'result') : ''}`
            : hits.length
              ? plural(hits.length, 'result')
              : `No results for “${q.trim()}”.`}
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
      <ThemeChoice
        pal={pal}
        theme={theme}
        label={fixed ? 'Colour around the page' : 'Page colour'}
        className={fixed ? '' : 'mt-5'}
        onTheme={onTheme}
      />
    </div>
  );
}
