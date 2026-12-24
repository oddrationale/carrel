/**
 * The PDF reader: PDF.js (its core, not its viewer) with Carrel's own scrolling pages. A part of the package
 * by itself, `@carrel/reader/pdf`, so that nobody downloads it before they open a PDF.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { ReaderLocator } from '../types.js';
import { type OpenPdf, isSmall, loadPdfjs, openPdf } from './document.js';
import type { Dest } from './page.js';
import { type PdfPlace, formatPlace, parsePlace, placeFor } from './place.js';
import { PdfError, type PdfSource } from './source.js';
import type {
  PdfReaderHandle,
  PdfReaderOptions,
  PdfRelocateEvent,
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
/** No contents list is longer than this, unless the file wants to do harm. */
const MAX_OUTLINE = 5000;
const MB = 1024 * 1024;

interface OutlineNode {
  title: string;
  dest: Dest | null;
  items: OutlineNode[];
}

interface Entry extends PdfTocItem {
  dest: Dest | null;
}

export function createPdfReader(root: HTMLElement, opts: PdfReaderOptions): PdfReaderHandle {
  const small = isSmall();
  let theme = opts.theme ?? 'light';
  let pictures = opts.pictures ?? 'keep';
  let gone = false;
  let open: OpenPdf | null = null;
  let source: PdfSource | null = null;
  let viewer: PdfViewer | null = null;
  let entries: Entry[] = [];
  let last: PdfRelocateEvent | null = null;
  let telling: ReturnType<typeof setTimeout> | undefined;
  let toldAt = 0;
  let reopening = false;

  const doc = (): PDFDocumentProxy => {
    if (!open) throw new Error('Not open yet');
    return open.doc;
  };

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
    };
  };

  const tell = () => {
    clearTimeout(telling);
    telling = undefined;
    if (gone || !viewer) return;
    toldAt = performance.now();
    last = locationNow();
    opts.onRelocate?.(last);
  };
  const tellSoon = () => {
    telling ??= setTimeout(tell, Math.max(0, TELL_MS - (performance.now() - toldAt)));
  };

  const openFile = async () => {
    const opened = await openPdf(loadPdfjs(), {
      url: opts.bookUrl,
      assetsUrl: opts.assetsUrl,
      fetch: opts.fetch ?? ((input, init) => fetch(input, init)),
      ...(opts.renewUrl ? { renewUrl: () => opts.renewUrl!() } : {}),
      onSource: (s) => (source = s),
      onWaiting: (waiting) => viewer?.setLate(waiting ? 'Waiting for the connection…' : ''),
      onLost: (error) => {
        if (gone) return;
        // What is on screen stays there: only what comes next is missing.
        viewer?.setLate(error.message);
      },
    });
    if (gone) {
      opened.close();
      throw new DOMException('The reader was closed', 'AbortError');
    }
    return opened;
  };

  /** Where a link or an entry of the contents leads. */
  const placeOf = async (dest: Dest | null): Promise<PdfPlace | null> => {
    const explicit = typeof dest === 'string' ? await doc().getDestination(dest) : dest;
    if (!Array.isArray(explicit)) return null;
    const [ref, kind] = explicit as [unknown, { name?: string } | undefined];
    let index: number;
    if (typeof ref === 'number') index = ref;
    else if (ref && typeof ref === 'object')
      index = await doc().getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
    else return null;
    const page = index + 1;
    if (!(page >= 1 && page <= doc().numPages)) return null;
    const top = { XYZ: explicit[3], FitH: explicit[2], FitBH: explicit[2], FitR: explicit[5] }[
      kind?.name ?? ''
    ];
    if (typeof top !== 'number') return { page, y: 0 };
    const viewport = (await doc().getPage(page)).getViewport({ scale: 1 });
    const left = kind?.name === 'XYZ' && typeof explicit[2] === 'number' ? explicit[2] : 0;
    const [, y] = viewport.convertToViewportPoint(left, top) as [number, number];
    const down = y / viewport.height;
    // (To the very bottom is a mistake that some programs make.)
    return { page, y: down > 0.01 && down < 0.99 ? down - 0.005 : 0 };
  };

  const goToPlace = async (place: PdfPlace) => {
    if (!viewer) return;
    if (!viewer.layout.knows(place.page)) {
      const { width, height } = (await doc().getPage(place.page)).getViewport({ scale: 1 });
      viewer?.learn(place.page, { width, height });
    }
    if (gone) return;
    viewer.goTo(place);
    tell();
  };

  const follow = async (find: () => Promise<PdfPlace | null>) => {
    if (!viewer) return;
    const from = locationNow();
    const place = await find().catch(() => null);
    if (!place || gone) return;
    await goToPlace(place);
    opts.onFollow?.(from);
  };

  const readOutline = async () => {
    const outline = (await doc().getOutline()) as OutlineNode[] | null;
    const list: Entry[] = [];
    const add = (nodes: OutlineNode[], level: number) => {
      for (const { title, dest, items } of nodes) {
        if (list.length >= MAX_OUTLINE) return;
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
      while (viewer?.isDrawing && !gone) await new Promise((r) => setTimeout(r, 50));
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
    const explicit = typeof dest === 'string' ? await doc().getDestination(dest) : dest;
    const ref: unknown = Array.isArray(explicit) ? explicit[0] : null;
    if (typeof ref === 'number') return ref;
    if (!ref || typeof ref !== 'object') return null;
    return doc().getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
  };

  /**
   * PDF.js keeps every part of the file it was given until the document is closed. In a long book with
   * scanned pages that would add up to the whole file, so now and then the document is opened again.
   */
  const reopenWhenHeavy = async () => {
    if (!open || reopening || gone || open.source.given < (small ? 64 : 256) * MB) return;
    reopening = true;
    try {
      const old = open;
      const next = await openFile();
      open = next;
      viewer?.reload();
      old.close();
    } catch {
      // The document that is open still works. Try again after as much again.
      if (open) {
        source = open.source;
        open.source.given = 0;
      }
    } finally {
      reopening = false;
    }
  };

  const start = async () => {
    const opening = openFile();
    opening.catch(() => {});
    const [opened, at] = await Promise.all([opening, opts.start]);
    open = opened;
    const pageCount = open.doc.numPages;
    const place = placeFor(at, pageCount) ?? { page: 1, y: 0 };
    const [pdfjs, page] = await Promise.all([
      loadPdfjs(),
      open.doc.getPage(place.page).catch(() => null),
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
      doc,
      pageCount,
      size,
      small,
      look: () => ({ theme, pictures }),
      ...(opts.fit ? { fit: opts.fit } : {}),
      onMove: tellSoon,
      onArrange: () => {
        if (last && viewer && last.page !== viewer.page) tellSoon();
      },
      onTap: (e) => opts.onTap?.(e),
      onZoom: (e) => opts.onZoom?.(e),
      onIdle: () => void reopenWhenHeavy(),
      onDest: (dest) => void follow(() => placeOf(dest)),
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
    viewer.show(place);
    const info = (await open.doc.getMetadata().catch(() => null))?.info as
      | { Title?: unknown }
      | undefined;
    if (gone) return;
    opts.onReady?.({ title: typeof info?.Title === 'string' ? info.Title : '', pageCount });
    tell();
    void readOutline().catch(() => opts.onToc?.([]));
  };

  const ready = start().catch((cause: unknown) => {
    if (gone) return;
    const error =
      cause instanceof PdfError
        ? cause
        : new PdfError('failed', 'Something went wrong while opening the PDF.', { cause });
    destroy();
    opts.onError?.(error);
    throw error;
  });
  ready.catch(() => {});

  function destroy() {
    gone = true;
    clearTimeout(telling);
    viewer?.destroy();
    viewer = null;
    source?.close();
    open?.close();
    open = null;
  }

  const goTo = async (target: ReaderLocator | string) => {
    await ready;
    if (!viewer) return;
    const href = typeof target === 'string' ? target : target.href;
    if (href?.startsWith(OUTLINE)) {
      const entry = entries[Number(href.slice(OUTLINE.length))];
      const place = entry && (await placeOf(entry.dest));
      if (place) await goToPlace(place);
      return;
    }
    const place =
      typeof target === 'string' ? parsePlace(target) : placeFor(target, viewer.layout.pageCount);
    if (place && place.page <= viewer.layout.pageCount) await goToPlace(place);
  };

  return {
    ready,
    goTo,
    async goToPage(page) {
      await ready;
      if (!viewer) return;
      const n = Math.min(viewer.layout.pageCount, Math.max(1, Math.round(page) || 1));
      await goToPlace({ page: n, y: 0 });
    },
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
