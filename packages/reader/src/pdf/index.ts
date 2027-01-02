/**
 * The PDF reader: PDF.js (its core, not its viewer) with Carrel's own scrolling pages. A part of the package
 * by itself, `@carrel/reader/pdf`, so that nobody downloads it before they open a PDF.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { findPassages } from '../passages.js';
import type { GoToOptions, HighlightArea, ReaderBookmark, ReaderLocator } from '../types.js';
import { type OpenPdf, isSmall, loadPdfjs, openPdf } from './document.js';
import { type PdfHighlight, partOf, watchSelection } from './highlights.js';
import type { Dest } from './page.js';
import { type PdfPlace, formatPlace, fractionOf, parsePlace, placeFor } from './place.js';
import { findIn, fold } from './search.js';
import { PdfError, type PdfSource } from './source.js';
import type {
  PdfReaderHandle,
  PdfReaderOptions,
  PdfRelocateEvent,
  PdfSearchHit,
  PdfTocItem,
  PdfZoomEvent,
} from './types.js';
import { PdfViewer } from './viewer.js';

export type * from './types.js';
export { pdfKey } from './keys.js';
export { PdfError } from './source.js';
export { parsePlace } from './place.js';

/** How often a move is told while the reader scrolls. */
const TELL_MS = 200;
const OUTLINE = '#outline=';
const MB = 1024 * 1024;
/** Between the tries to open the document again. */
const REOPEN_PAUSES = [1000, 3000, 8000, 20_000];

interface OutlineNode {
  title: string;
  dest: Dest | null;
  items: OutlineNode[];
}

interface Entry extends PdfTocItem {
  dest: Dest | null;
}

/** The `href` of a search hit: the page, and which of its letters. */
const FOUND = /^#page=(\d+)&found=(\d+)-(\d+)$/;
/** How long a search may keep the browser from drawing a frame. */
const BUSY_MS = 10;

/** Where a highlight is, as it is kept. */
const highlightPlace = (page: number, areas: HighlightArea[], pageCount: number) => ({
  locator: { page, areas },
  fraction: fractionOf({ page, y: areas[0]!.y }, pageCount),
  label: `Page ${page}`,
});

export function createPdfReader(root: HTMLElement, opts: PdfReaderOptions): PdfReaderHandle {
  const small = isSmall();
  let theme = opts.theme ?? 'light';
  let pictures = opts.pictures ?? 'keep';
  let gone = false;
  let open: OpenPdf | null = null;
  let source: PdfSource | null = null;
  /** The document, or the one that is being opened in its place. */
  let current: Promise<PDFDocumentProxy> = Promise.reject(new Error('Not open yet'));
  current.catch(() => {});
  /** The document has been closed. What it was asked isn't answered any more. */
  let closed = new AbortController();
  let viewer: PdfViewer | null = null;
  let entries: Entry[] = [];
  let last: PdfRelocateEvent | null = null;
  let telling: ReturnType<typeof setTimeout> | undefined;
  let toldAt = 0;
  /** They have moved since the last time it was told. */
  let moved = false;
  /** Counts the moves. What a link leads to can take a while to find, and by then they may be elsewhere. */
  let moves = 0;

  /** Asks the document something, and the next one if it is opened again meanwhile. */
  const ask = async <T>(question: (doc: PDFDocumentProxy) => Promise<T>): Promise<T> => {
    for (;;) {
      const asked = current;
      const doc = await asked;
      try {
        return await new Promise<T>((done, fail) => {
          closed.signal.addEventListener('abort', () => fail(new Error('Closed')), { once: true });
          question(doc).then(done, fail);
        });
      } catch (error) {
        if (gone || asked === current) throw error;
      }
    }
  };

  let highlights: PdfHighlight[] = [];
  /** The search hit that was gone to, and where they were before they looked at hits. */
  let hit: { page: number; areas: HighlightArea[]; from: PdfRelocateEvent } | null = null;
  const unwatch = new AbortController();
  let selection: ReturnType<typeof watchSelection> | undefined;

  const locationNow = (): PdfRelocateEvent => {
    const { place, page, fraction, layout } = viewer!;
    let chapter = '';
    for (const { page: at, label } of entries) {
      if (at === undefined) continue;
      if (at > page) break;
      chapter = label;
    }
    return {
      locator: { href: formatPlace(place), fraction },
      fraction,
      chapterLabel: chapter,
      chapterTitle: chapter,
      sectionIndex: page - 1,
      sectionCount: layout.pageCount,
      page,
      pageCount: layout.pageCount,
      moved,
    };
  };

  /** Null until they are given: nothing is told to a caller that knows no bookmarks. */
  let bookmarks: ReaderBookmark[] | null = null;
  let toldBookmarks: string | null = null;
  const tellBookmarks = () => {
    if (!bookmarks || !last) return;
    const { page } = last;
    const here = bookmarks.filter((b) => parsePlace(b.href)?.page === page).map((b) => b.id);
    const key = JSON.stringify(here);
    if (key === toldBookmarks) return;
    toldBookmarks = key;
    opts.onBookmarks?.(here);
  };

  const tell = () => {
    clearTimeout(telling);
    telling = undefined;
    if (gone || !viewer) return;
    toldAt = performance.now();
    last = locationNow();
    moved = false;
    opts.onRelocate?.(last);
    tellBookmarks();
  };
  const tellSoon = () => {
    telling ??= setTimeout(tell, Math.max(0, TELL_MS - (performance.now() - toldAt)));
  };

  const onMove = (rest = false) => {
    if (!rest) moves++;
    moved = true;
    opts.onMove?.(locationNow());
    tellSoon();
    selection?.moved();
  };

  const openFile = async (patient = false): Promise<OpenPdf> => {
    const opened = await openPdf(loadPdfjs(), {
      url: opts.bookUrl,
      assetsUrl: opts.assetsUrl,
      ...(opts.assets ? { assets: opts.assets } : {}),
      fetch: opts.fetch ?? ((input, init) => fetch(input, init)),
      ...(opts.renewUrl ? { renewUrl: () => opts.renewUrl!() } : {}),
      patient,
      onSource: (s) => (source = s),
      onWaiting: (waiting) => viewer?.setLate(waiting ? 'Waiting for the connection…' : ''),
      onLost: (error) => {
        if (gone) return;
        if (!viewer?.hasPage && !seen) return fail(error);
        // What is on screen stays there: only what comes next is missing.
        viewer?.setLate(error.message);
      },
    });
    if (gone) {
      opened.close();
      throw new DOMException('The reader was closed', 'AbortError');
    }
    // (Right here: whatever else goes wrong from now on, it is closed with the reader.)
    open = opened;
    givenAtFirst = opened.source.given;
    if (patient) opened.reading();
    return opened;
  };
  let givenAtFirst = 0;
  /** There has been a page to look at. */
  let seen = false;

  /** Where a link or an entry of the contents leads. */
  const placeOf = async (dest: Dest | null): Promise<PdfPlace | null> => {
    const explicit = typeof dest === 'string' ? await ask((doc) => doc.getDestination(dest)) : dest;
    if (!Array.isArray(explicit)) return null;
    const [ref, kind] = explicit as [unknown, { name?: string } | undefined];
    let index: number;
    if (typeof ref === 'number') index = ref;
    else if (ref && typeof ref === 'object') index = await pageIndex(ref);
    else return null;
    const page = index + 1;
    if (!viewer || !(page >= 1 && page <= viewer.layout.pageCount)) return null;
    const top = { XYZ: explicit[3], FitH: explicit[2], FitBH: explicit[2], FitR: explicit[5] }[
      kind?.name ?? ''
    ];
    if (typeof top !== 'number') return { page, y: 0 };
    const viewport = (await ask((doc) => doc.getPage(page))).getViewport({ scale: 1 });
    const left = kind?.name === 'XYZ' && typeof explicit[2] === 'number' ? explicit[2] : 0;
    const [, y] = viewport.convertToViewportPoint(left, top) as [number, number];
    const down = y / viewport.height;
    // (To the very bottom is a mistake that some programs make.)
    return { page, y: down > 0.01 && down < 0.99 ? down - 0.005 : 0 };
  };

  const goToPlace = (place: PdfPlace) => {
    if (gone || !viewer) return;
    viewer.halt();
    clearHighlights();
    viewer.goTo(place);
    onMove();
    tell();
  };

  const clearHighlights = () => {
    hit = null;
    viewer?.drawHighlights();
  };

  const goToHit = async (page: number, from: number, to: number) => {
    viewer?.halt();
    const mine = ++moves;
    const areas = await measure(page, from, to).catch(() => []);
    if (!viewer || gone || mine !== moves) return;
    viewer.halt();
    // (Where they have read until now still counts.)
    if (moved) tell();
    // Near the last one they are still looking for the right one.
    const before = hit && Math.abs(viewer.page - hit.page) < 2 ? hit.from : locationNow();
    hit = { page, areas, from: before };
    viewer.drawHighlights();
    viewer.goToArea(page, areas[0] ?? { x: 0, y: 0, width: 0, height: 0 });
    tell();
    if (before.page !== page) opts.onFollow?.(before, page);
  };

  /** Goes where this leads, unless they have moved by the time it is known. Returns whether it did. */
  const goWhenFound = async (find: () => Promise<PdfPlace | null>): Promise<boolean> => {
    viewer?.halt();
    const mine = ++moves;
    const place = await find().catch(() => null);
    // On a busy device the browser may not have told their last scroll yet.
    if (!gone) viewer?.settle();
    if (!place || gone || mine !== moves) return false;
    goToPlace(place);
    return true;
  };

  const follow = async (find: () => Promise<PdfPlace | null>) => {
    if (!viewer) return;
    const from = locationNow();
    if (await goWhenFound(find)) opts.onFollow?.(from);
  };

  /** What is on screen comes first. */
  const whenDrawn = async () => {
    while (viewer?.isDrawing && !gone) await new Promise((r) => setTimeout(r, 50));
  };

  const readOutline = async () => {
    // (The worker stops reading a list that is too long or too deep: scripts/build-pdfjs.mjs.)
    const outline = (await ask((doc) => doc.getOutline())) as OutlineNode[] | null;
    const list: Entry[] = [];
    const add = (nodes: OutlineNode[], level: number) => {
      for (const { title, dest, items } of nodes) {
        const label = title.replace(/\s+/g, ' ').trim();
        const entry: Entry = {
          label: label || 'Untitled',
          href: OUTLINE + list.length,
          level,
          dest,
        };
        list.push(entry);
        if (items?.length) {
          const next = list.length;
          add(items, level + 1);
          // A part that is only a heading leads to its first chapter.
          entry.dest ??= list[next]?.dest ?? null;
        }
      }
    };
    if (outline) add(outline, 0);
    const tellToc = () => opts.onToc?.(entries.map(({ dest: _d, ...item }) => item));
    if (gone) return;
    entries = list;
    tellToc();
    if (!list.length) return;
    // One after the other: each may need a piece of the file that nobody has asked for yet.
    for (const entry of list) {
      await whenDrawn();
      if (gone) return;
      const index = await pageOf(entry.dest).catch(() => null);
      if (index !== null) entry.page = index + 1;
    }
    if (gone) return;
    tellToc();
    if (last && locationNow().chapterTitle !== last.chapterTitle) tell();
  };

  /** Only the page: the place on it would mean loading the page. */
  const pageOf = async (dest: Dest | null): Promise<number | null> => {
    const explicit = typeof dest === 'string' ? await ask((doc) => doc.getDestination(dest)) : dest;
    const ref: unknown = Array.isArray(explicit) ? explicit[0] : null;
    if (typeof ref === 'number') return ref;
    return ref && typeof ref === 'object' ? pageIndex(ref) : null;
  };

  const pageIndex = (ref: object) =>
    ask((doc) => doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]));

  /**
   * PDF.js keeps every part of the file it was given until the document is closed. In a long book with
   * scanned pages that would add up to the whole file, so now and then the document is opened again: when
   * nothing is left to draw, or in the middle of scrolling when it has become twice as much. The old one is
   * closed first, so that there are never two. What is drawn stays on screen.
   */
  const reopenWhenHeavy = (idle: boolean) => {
    if (!open || gone || !(opts.local || navigator.onLine)) return;
    const most = (small ? 24 : 256) * MB * (idle ? 1 : 2);
    if (open.source.given - givenAtFirst < most) return;
    const old = open;
    open = null;
    current = openAgain();
    current.catch(() => {});
    viewer?.reload();
    closed.abort();
    closed = new AbortController();
    old.close();
  };

  const openAgain = async (): Promise<PDFDocumentProxy> => {
    for (let tries = 0; ; tries++) {
      try {
        const { doc } = await openFile(true);
        if (tries) viewer?.setLate('');
        return doc;
      } catch (error) {
        if (gone) throw error;
        const known = error instanceof PdfError && /^(missing|signed-out)$/.test(error.problem);
        viewer?.setLate(known ? error.message : 'Waiting for the connection…');
      }
      await new Promise((r) => setTimeout(r, REOPEN_PAUSES[Math.min(tries, 3)]));
      if (gone) throw new DOMException('The reader was closed', 'AbortError');
    }
  };

  const start = async () => {
    const opening = openFile();
    opening.catch(() => {});
    const [opened, at] = await Promise.all([opening, opts.start]);
    if (gone) return;
    const { doc, failed } = opened;
    current = Promise.resolve(doc);
    const pageCount = doc.numPages;
    const place = placeFor(at, pageCount) ?? { page: 1, y: 0 };
    const [pdfjs, page] = await Promise.all([
      loadPdfjs(),
      Promise.race([doc.getPage(place.page).catch(() => null), failed]),
    ]);
    if (gone) return;
    const viewport = page?.getViewport({ scale: 1 });
    const size =
      viewport && viewport.width > 0 && viewport.height > 0
        ? { width: viewport.width, height: viewport.height }
        : { width: 612, height: 792 };
    viewer = new PdfViewer({
      root,
      pdfjs,
      doc: () => current,
      pageCount,
      size,
      small,
      look: () => ({ theme, pictures }),
      highlightsOn: (page) => highlights.filter((h) => h.page === page),
      hitOn: (page) => (hit?.page === page ? hit.areas : []),
      ...(opts.fit ? { fit: opts.fit } : {}),
      onMove,
      onArrange: () => {
        if (last && viewer && last.page !== viewer.page) tellSoon();
        selection?.moved();
      },
      onTap: (e) => opts.onTap?.(e),
      onHighlight: (id) => opts.onHighlight?.(id),
      onZoom: (e) => opts.onZoom?.(e),
      onInput: () => {
        moves++;
      },
      onBreak: (idle) => {
        seen ||= !!viewer?.hasPage;
        reopenWhenHeavy(idle);
      },
      onDest: (dest) => void follow(() => placeOf(dest)),
      onDownload: opts.onDownload && (() => opts.onDownload!()),
      onAction: (name) =>
        void follow(async () => {
          const now = viewer!.page;
          const page = {
            NextPage: now + 1,
            PrevPage: now - 1,
            FirstPage: 1,
            LastPage: pageCount,
          }[name];
          return page && page >= 1 && page <= pageCount ? { page, y: 0 } : null;
        }),
    });
    selection = watchSelection(viewer.el, unwatch.signal, (selected) => {
      if (!selected) return opts.onSelect?.(null);
      const { page, areas, text, at, before, after } = selected;
      opts.onSelect?.({
        text,
        at,
        highlight: { ...highlightPlace(page, areas, pageCount), before, after },
      });
    });
    opened.reading();
    // (Before anything they do is told, and without waiting for anything else in the file.)
    opts.onReady?.({ pageCount });
    viewer.show(place);
    tell();
    void readOutline().catch(() => opts.onToc?.([]));
  };

  const fail = (error: PdfError) => {
    destroy();
    opts.onError?.(error);
  };

  const ready = start().catch((cause: unknown) => {
    if (gone) return;
    const error =
      cause instanceof PdfError
        ? cause
        : new PdfError('failed', 'Something went wrong.', { cause });
    fail(error);
    throw error;
  });
  ready.catch(() => {});

  function destroy() {
    gone = true;
    closed.abort();
    unwatch.abort();
    clearTimeout(telling);
    viewer?.destroy();
    viewer = null;
    source?.close();
    open?.close();
    open = null;
  }

  /** The text of each page that was looked through, also as it is compared. */
  const texts = new Map<number, { raw: string; folded: string }>();
  const textOf = async (number: number) => {
    let text = texts.get(number);
    if (!text) {
      await whenDrawn();
      reopenWhenHeavy(true);
      const { items } = await ask(async (doc) =>
        (await doc.getPage(number)).getTextContent({ includeMarkedContent: false }),
      );
      // (As it is in the text layer.)
      const raw = items.map((t) => ('str' in t ? t.str + (t.hasEOL ? '\n' : '') : '')).join('');
      text = { raw, folded: fold(raw).text };
      texts.set(number, text);
    }
    return text;
  };

  /** Where a part of the text of a page is on it. */
  const measure = async (number: number, from: number, to: number) => {
    await whenDrawn();
    if (gone) throw new Error('Closed');
    return viewer!.measure(number, (page) => partOf(page, from, to).areas);
  };

  let searches = 0;
  let hasText = true;
  async function* search(query: string, signal?: AbortSignal): AsyncGenerator<PdfSearchHit> {
    const mine = ++searches;
    await ready;
    const wanted = fold(query).text.trim();
    if (!wanted) return;
    let some = false;
    let since = performance.now();
    for (let page = 1; page <= viewer!.layout.pageCount; page++) {
      if (performance.now() - since > BUSY_MS) {
        await new Promise((r) => setTimeout(r));
        since = performance.now();
      }
      // (A page that can't be read has nothing to find.)
      const text = await textOf(page).catch(() => null);
      if (gone || signal?.aborted || mine !== searches) return;
      some ||= !!text?.folded.trim();
      if (!text?.folded.includes(wanted)) continue;
      for (const { start, end, pre, match, post } of findIn(text.raw, wanted)) {
        const href = `#page=${page}&found=${start}-${end}`;
        const excerpt = pre + match + post;
        yield { href, excerpt, pre, match, post, chapterLabel: `Page ${page}` };
      }
    }
    hasText = some;
  }

  const findHighlights: PdfReaderHandle['findHighlights'] = async (passages) => {
    await ready;
    const pageCount = viewer!.layout.pageCount;
    const found = await findPassages(
      passages,
      pageCount,
      async (i) => (await textOf(i + 1)).raw,
      (i, y) => fractionOf({ page: i + 1, y }, pageCount),
    );
    const answer: Awaited<ReturnType<PdfReaderHandle['findHighlights']>> = [];
    for (const { id } of passages) {
      const at = found.get(id);
      const areas = at && (await measure(at.part + 1, at.from, at.to));
      answer.push({
        id,
        place: areas?.length ? highlightPlace(at!.part + 1, areas, pageCount) : null,
      });
    }
    return answer;
  };

  const goTo = async (target: ReaderLocator | string, { highlight }: GoToOptions = {}) => {
    await ready;
    if (!viewer) return;
    const href = typeof target === 'string' ? target : target.href;
    const found = highlight && FOUND.exec(href ?? '');
    if (found) return goToHit(Number(found[1]), Number(found[2]), Number(found[3]));
    if (href?.startsWith(OUTLINE)) {
      const entry = entries[Number(href.slice(OUTLINE.length))];
      if (entry) await goWhenFound(() => placeOf(entry.dest));
      return;
    }
    const place =
      typeof target === 'string' ? parsePlace(target) : placeFor(target, viewer.layout.pageCount);
    if (place && place.page <= viewer.layout.pageCount) goToPlace(place);
  };

  return {
    ready,
    goTo,
    async goToPage(page) {
      await ready;
      if (!viewer) return;
      const n = Math.min(viewer.layout.pageCount, Math.max(1, Math.round(page) || 1));
      goToPlace({ page: n, y: 0 });
    },
    search,
    get hasText() {
      return hasText;
    },
    clearHighlights,
    setBookmarks(next) {
      bookmarks = next;
      toldBookmarks = null;
      tellBookmarks();
    },
    setHighlights(next) {
      highlights = next.flatMap((h) => ('page' in h ? [h] : []));
      viewer?.drawHighlights();
    },
    findHighlights,
    setTheme(next) {
      theme = next;
      viewer?.setTheme(next);
    },
    setPictures(next) {
      pictures = next;
      viewer?.setTheme(theme);
    },
    setFit: (fit) => {
      if (viewer) viewer.setFit(fit);
      else opts = { ...opts, fit };
    },
    zoomBy: (factor) => viewer?.setZoom(viewer.layout.zoom * factor),
    get zoom(): PdfZoomEvent {
      return viewer?.zoom ?? { fit: opts.fit ?? 'width', zoom: 1, percent: 100 };
    },
    scroll: (direction, unit = 'page') => viewer?.scroll(direction, unit),
    turn: (side) => viewer?.turn(side),
    clearSelection: () => getSelection()?.removeAllRanges(),
    focus: () => viewer?.el.focus({ preventScroll: true }),
    flush() {
      viewer?.settle();
      if (moved) tell();
    },
    get location() {
      return last;
    },
    get toc() {
      return entries.map(({ dest: _d, ...item }) => item);
    },
    get pageCount() {
      return viewer?.layout.pageCount ?? 0;
    },
    destroy,
  };
}
