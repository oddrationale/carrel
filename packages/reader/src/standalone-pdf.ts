/** The part of the standalone page for PDFs, loaded only for them. See standalone.ts and README.md. */
import { createPdfReader, pdfKey } from './pdf/index.js';
import type {
  PdfAssets,
  PdfFit,
  PdfPictures,
  PdfProblem,
  PdfRelocateEvent,
  PdfSelectionEvent,
  PdfTocItem,
} from './pdf/index.js';
import { type SearchResults, searchCommands } from './standalone-search.js';
import type {
  FoundHighlight,
  Passage,
  ReaderBookmark,
  ReaderHighlight,
  ReaderLocator,
  ReaderTheme,
} from './types.js';

export type PdfOutMessage =
  | {
      type: 'ready';
      sectionCount: number;
      pageCount: number;
      layout: 'pdf';
      step: true;
      search: true;
    }
  | { type: 'relocate'; [k: string]: unknown }
  | { type: 'move'; [k: string]: unknown }
  | { type: 'toc'; items: PdfTocItem[] }
  | { type: 'bookmarks'; here: string[] }
  | { type: 'tap'; x: number; y: number }
  | ({ type: 'selection' } & (PdfSelectionEvent | { text: null }))
  | { type: 'highlightTap'; id: string }
  | { type: 'highlightsFound'; found: FoundHighlight<unknown>[] }
  | { type: 'zoom'; fit: PdfFit; zoom: number; percent: number }
  | { type: 'follow'; page: number; href: string; hit?: number }
  | SearchResults
  | { type: 'renewLink' }
  /** They asked for the file itself. */
  | { type: 'download' }
  | { type: 'error'; message: string; problem: PdfProblem };

type PdfCommand =
  | {
      type: 'goTo';
      target?: ReaderLocator | string;
      locator?: ReaderLocator;
      href?: string;
      highlight?: boolean;
    }
  | { type: 'search'; query: string }
  | { type: 'clearSearch' }
  | { type: 'goToPage'; page: number }
  | { type: 'setBookmarks'; bookmarks: ReaderBookmark[] }
  | { type: 'setHighlights'; highlights: ReaderHighlight[] }
  | { type: 'findHighlights'; passages: Passage[] }
  | { type: 'setTheme'; theme: ReaderTheme }
  | { type: 'setPictures'; pictures: PdfPictures }
  | { type: 'setFit'; fit: PdfFit }
  | { type: 'zoomBy'; factor: number }
  | { type: 'setSrc'; src?: string }
  | { type: 'step'; dir: 1 | -1 }
  | { type: 'clearSelection' };

/** How long the app has to answer `renewLink`. Then the reader asks again. */
const RENEW_MS = 8000;

export function startPdf(page: {
  root: HTMLElement;
  src: string;
  params: URLSearchParams;
  edition: string | undefined;
  start: ReaderLocator | null;
  theme: ReaderTheme;
  fetch: typeof fetch;
  assets: PdfAssets | undefined;
  ownBook(raw: string): string | null;
  setPageTheme(theme: ReaderTheme): void;
  showStatus(text: string): void;
  post: (message: PdfOutMessage) => void;
}): { handle: (command: { type: string }) => void; reader: unknown } {
  const { post, params } = page;
  const fit = params.get('fit');
  const renewing = new Set<(src: string | null) => void>();
  const place = (e: PdfRelocateEvent) => ({
    ...e,
    minutesLeftInChapter: null,
    locator: page.edition ? { editionId: page.edition, ...e.locator } : e.locator,
  });

  const reader = createPdfReader(page.root, {
    bookUrl: page.src,
    assetsUrl: new URL('./', location.href).href,
    // (Both come from the app then.)
    ...(page.assets ? { assets: page.assets, local: true } : {}),
    fetch: page.fetch,
    start: page.start,
    theme: page.theme,
    pictures: params.get('pictures') === 'invert' ? 'invert' : 'keep',
    ...(fit === 'width' || fit === 'page' ? { fit } : {}),
    // The app has the key to the file, and it works for a while only.
    renewUrl: () =>
      new Promise((done, fail) => {
        const end = (src: string | null) => {
          clearTimeout(timer);
          renewing.delete(end);
          if (src) done(src);
          else fail(new Error('No new link'));
        };
        const timer = setTimeout(() => end(null), RENEW_MS);
        renewing.add(end);
        post({ type: 'renewLink' });
      }),
    onReady: ({ pageCount }) => {
      page.showStatus('');
      post({
        type: 'ready',
        sectionCount: pageCount,
        pageCount,
        layout: 'pdf',
        step: true,
        search: true,
      });
    },
    onToc: (items) => post({ type: 'toc', items }),
    onRelocate: (e) => post({ type: 'relocate', ...place(e) }),
    // (The app can close the page at any moment, and then it is too late to ask where they were.)
    onMove: (e) => post({ type: 'move', ...place(e) }),
    onBookmarks: (here) => post({ type: 'bookmarks', here }),
    onTap: (e) => post({ type: 'tap', ...e }),
    onSelect: (e) => post({ type: 'selection', ...(e ?? { text: null }) }),
    onHighlight: (id) => post({ type: 'highlightTap', id }),
    onZoom: (e) => post({ type: 'zoom', ...e }),
    onFollow: (from, hit) =>
      post({ type: 'follow', page: from.page, href: from.locator.href, ...(hit && { hit }) }),
    onDownload: () => post({ type: 'download' }),
    onError: (error) => {
      page.showStatus(error.message);
      post({ type: 'error', message: error.message, problem: error.problem });
    },
  });

  document.addEventListener('keydown', (e) => {
    // (A link or button of the page has its own use for some keys.)
    if ((e.target as Element).closest?.('a, button') && (e.key === ' ' || e.key === 'Enter'))
      return;
    if (pdfKey(reader, e)) e.preventDefault();
  });

  const finder = searchCommands(reader, post);
  const flush = () => reader.flush();
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', flush);

  const handle = (input: { type: string }) => {
    const cmd = input as PdfCommand;
    switch (cmd.type) {
      case 'goTo': {
        const target = cmd.target ?? cmd.locator ?? cmd.href;
        if (target) void reader.goTo(target, { highlight: !!cmd.highlight }).catch(() => {});
        break;
      }
      case 'search':
        void finder.search(String(cmd.query));
        break;
      case 'clearSearch':
        finder.clear();
        break;
      case 'goToPage':
        void reader.goToPage(Number(cmd.page)).catch(() => {});
        break;
      case 'setBookmarks':
        reader.setBookmarks(Array.isArray(cmd.bookmarks) ? cmd.bookmarks : []);
        break;
      case 'setHighlights':
        reader.setHighlights(Array.isArray(cmd.highlights) ? cmd.highlights : []);
        break;
      case 'findHighlights':
        reader.findHighlights(cmd.passages).then(
          (found) => post({ type: 'highlightsFound', found }),
          () => {},
        );
        break;
      case 'setTheme':
        page.setPageTheme(cmd.theme);
        reader.setTheme(cmd.theme);
        break;
      case 'setPictures':
        reader.setPictures(cmd.pictures === 'invert' ? 'invert' : 'keep');
        break;
      case 'setFit':
        reader.setFit(cmd.fit === 'page' ? 'page' : 'width');
        break;
      case 'zoomBy':
        if (cmd.factor > 0) reader.zoomBy(cmd.factor);
        break;
      case 'setSrc': {
        // (Without an address the app says that it has none.)
        const src = cmd.src ? page.ownBook(cmd.src) : null;
        if (src || !cmd.src) for (const end of renewing) end(src);
        break;
      }
      case 'step':
        if (cmd.dir === 1 || cmd.dir === -1) reader.scroll(cmd.dir, 'page');
        break;
      case 'clearSelection':
        reader.clearSelection();
        break;
    }
  };
  return { handle, reader };
}
