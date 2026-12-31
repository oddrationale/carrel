/**
 * reader.html: the standalone reader the server serves at /reader/ (Android WebView, iframes,
 * or a plain browser for testing). See README.md for the URL shape and the bridge messages.
 */
import { createReader } from './index.js';
import type { PdfOutMessage } from './standalone-pdf.js';
import { palettes } from './theme.js';
import type {
  ReadAlongGranularity,
  ReadAlongSpan,
  ReaderBookmark,
  ReaderFlow,
  FoundHighlight,
  Passage,
  ReaderHighlight,
  ReaderLayout,
  ReaderLocator,
  ReaderTheme,
  SearchHit,
  SelectionEvent,
} from './types.js';

/**
 * The version of the messages below, sent as `v` in each one. The page comes from the server, so it can
 * be newer or older than the app around it. Raise it only when an app that knows the version before
 * would get something wrong; a new message or field doesn't need it. Apps send theirs as `v` too.
 */
export const MESSAGES_VERSION = 1;

type OutMessage =
  | PdfOutMessage
  | { type: 'ready'; title: string; sectionCount: number; layout: ReaderLayout; step: true }
  | { type: 'relocate'; [k: string]: unknown }
  | { type: 'toc'; items: unknown[] }
  | { type: 'searchResults'; query: string; hits: SearchHit[]; total: number; done: boolean }
  | { type: 'matchResult'; href: string; found: boolean }
  | { type: 'error'; message: string }
  | { type: 'bookmarks'; here: string[] }
  | { type: 'tap'; x: number; y: number }
  | { type: 'highlightTap'; id: string }
  | { type: 'highlightsFound'; found: FoundHighlight<unknown>[] }
  | ({ type: 'selection' } & (SelectionEvent | { text: null }))
  | { type: 'readAlongSeek'; spanIndex: number }
  | { type: 'spanOnScreen'; onScreen: boolean; id?: string | number }
  | { type: 'spanAt'; spanIndex: number | null; id?: string | number };

/** `v` is the app's version of the messages (none from apps before it was added). */
type Command = { v?: number } & (
  | {
      type: 'goTo';
      target?: ReaderLocator | string;
      locator?: ReaderLocator;
      cfi?: string;
      href?: string;
      fraction?: number;
      highlight?: boolean;
    }
  | { type: 'search'; query?: string; q?: string }
  | { type: 'clearSearch' }
  | { type: 'setTheme'; theme: ReaderTheme }
  | { type: 'setFontSize'; size?: number; fontSize?: number }
  | { type: 'setFlow'; flow: ReaderFlow }
  | { type: 'clearSelection' }
  | { type: 'flush' }
  | { type: 'setBookmarks'; bookmarks: ReaderBookmark[] }
  | { type: 'setHighlights'; highlights: ReaderHighlight[] }
  | { type: 'findHighlights'; passages: Passage[] }
  | { type: 'goToFirstMatch'; href: string; phrase?: string; q?: string }
  | { type: 'highlightPhrase'; text: string }
  | { type: 'nextSection' }
  | { type: 'prevSection' }
  | { type: 'step'; dir: 1 | -1 }
  | { type: 'setSpans'; spans: ReadAlongSpan[]; granularity?: ReadAlongGranularity }
  | { type: 'highlight'; spanIndex?: number | null; index?: number | null }
  | { type: 'spokenAt'; ms: number }
  | { type: 'clearReadAlong' }
  | { type: 'spanAt'; locator?: ReaderLocator | string | null; id?: string | number }
  | { type: 'spanOnScreen'; spanIndex: number; id?: string | number }
);

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(data: string): void };
    carrel?: { handle(cmd: Command | string): void; reader?: unknown };
  }
}

const COMMANDS = new Set([
  'goTo',
  'search',
  'clearSearch',
  'setTheme',
  'setFontSize',
  'setFlow',
  'clearSelection',
  'flush',
  'setBookmarks',
  'setHighlights',
  'findHighlights',
  'goToFirstMatch',
  'highlightPhrase',
  'nextSection',
  'prevSection',
  'step',
  'setSpans',
  'highlight',
  'spokenAt',
  'clearReadAlong',
  'spanAt',
  'spanOnScreen',
]);
const MAX_HITS = 300;

const params = new URLSearchParams(location.search);
const edition = params.get('edition') ?? undefined;

/**
 * The book's address, when it is on this server. Anyone can make a link to this page, and it needs no
 * sign-in, so a book from somewhere else would show its maker's pages under this server's address.
 */
function ownBook(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw, location.href);
  } catch {
    return null;
  }
  // (A blob: address has an origin too: that of the page that made it.)
  if (!/^https?:$/.test(url.protocol) || url.origin !== location.origin) return null;
  if (url.username || url.password) return null;
  return url.href;
}

const srcParam = params.get('src');
const src = srcParam && ownBook(srcParam);

/**
 * Send the link's key as a header. Each time the book is opened it has another one, and an address that
 * stays the same is what lets the browser keep the book instead of downloading it again.
 */
const fetchFromServer: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const key = url.searchParams.get('k');
  if (!key) return fetch(url, init);
  url.searchParams.delete('k');
  const headers = new Headers(init?.headers);
  headers.set('X-Carrel-Link', key);
  return fetch(url, { ...init, headers });
};

const fetchBook: typeof fetch = (src && window.carrelPhone?.fetchBook(src)) || fetchFromServer;

const parseStart = (raw: string | null): ReaderLocator | null => {
  if (!raw) return null;
  if (raw.startsWith('epubcfi(')) return { cfi: raw };
  try {
    const v = JSON.parse(raw) as ReaderLocator;
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
};

const themeParam = params.get('theme');
const theme: ReaderTheme =
  themeParam === 'dark' || themeParam === 'sepia' || themeParam === 'light'
    ? themeParam
    : matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
const fontSize = Number(params.get('fontSize') ?? params.get('size')) || 18;
const flow: ReaderFlow = params.get('flow') === 'paginated' ? 'paginated' : 'scrolled';
const searchQ = params.get('q');
const searchHref = params.get('href');

const post = (out: OutMessage) => {
  const msg = { v: MESSAGES_VERSION, ...out };
  try {
    window.ReactNativeWebView?.postMessage(JSON.stringify(msg));
  } catch {
    /* ignore */
  }
  if (window.parent && window.parent !== window) {
    try {
      window.parent.postMessage(msg, '*');
    } catch {
      /* ignore */
    }
  }
};

const setPageTheme = (t: ReaderTheme) => {
  document.documentElement.style.background = palettes[t].bg;
  document.documentElement.style.colorScheme = palettes[t].scheme;
  document.documentElement.dataset.theme = t;
};
setPageTheme(theme);

const root = document.getElementById('reader')!;
const status = document.getElementById('status')!;

const showStatus = (text: string) => {
  status.textContent = text;
  status.hidden = !text;
};

if (srcParam && !src) {
  showStatus('This page only opens books from its own server.');
  post({ type: 'error', message: 'The book is on another server' });
} else if (!src) {
  showStatus('No book to open. Add ?src=<file URL> to the address.');
  post({ type: 'error', message: 'Missing src parameter' });
} else if (params.get('format') === 'pdf') {
  void openPdf(src);
} else {
  const reader = createReader(root, {
    bookUrl: src,
    fetch: fetchBook,
    start: searchQ && searchHref ? { href: searchHref } : parseStart(params.get('start')),
    theme,
    fontSize,
    flow,
    onReady: (info) => {
      showStatus('');
      post({ type: 'ready', ...info, step: true });
    },
    onToc: (items) => post({ type: 'toc', items }),
    onRelocate: (e) => {
      post({
        type: 'relocate',
        ...e,
        // Not left out when unknown: Android apps from before fixed layouts would say "About NaN min left".
        minutesLeftInChapter: e.minutesLeftInChapter ?? null,
        locator: edition ? { editionId: edition, ...e.locator } : e.locator,
      });
    },
    onBookmarks: (here) => post({ type: 'bookmarks', here }),
    onTap: (e) => post({ type: 'tap', ...e }),
    onHighlight: (id) => post({ type: 'highlightTap', id }),
    onSelect: (e) => post({ type: 'selection', ...(e ?? { text: null }) }),
    onReadAlongSeek: (e) => post({ type: 'readAlongSeek', spanIndex: e.spanIndex }),
    onError: (err) => {
      showStatus('Can’t open this book.');
      post({ type: 'error', message: err.message });
    },
  });
  window.carrel = { handle, reader };

  let searchRun = 0;
  const runSearch = async (query: string) => {
    const run = ++searchRun;
    const hits: SearchHit[] = [];
    let total = 0;
    try {
      for await (const hit of reader.search(query)) {
        if (run !== searchRun) return;
        total++;
        if (hits.length < MAX_HITS) hits.push(hit);
      }
    } catch (err) {
      post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
    if (run === searchRun) post({ type: 'searchResults', query, hits, total, done: true });
  };

  function handle(input: Command | string) {
    let cmd: Command;
    try {
      cmd = typeof input === 'string' ? (JSON.parse(input) as Command) : input;
    } catch {
      return;
    }
    if (!cmd || !COMMANDS.has(cmd.type)) return;
    const fail = (err: unknown) =>
      post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    switch (cmd.type) {
      case 'goTo': {
        const target =
          cmd.target ??
          cmd.locator ??
          cmd.cfi ??
          cmd.href ??
          (typeof cmd.fraction === 'number' ? { fraction: cmd.fraction } : undefined);
        if (target) reader.goTo(target, { highlight: !!cmd.highlight }).catch(fail);
        break;
      }
      case 'search': {
        const q = (cmd.query ?? cmd.q ?? '').trim();
        if (q) void runSearch(q);
        break;
      }
      case 'clearSearch':
        searchRun++;
        reader.clearHighlights();
        break;
      case 'setTheme':
        setPageTheme(cmd.theme);
        reader.setTheme(cmd.theme);
        break;
      case 'setFontSize':
        reader.setFontSize(Number(cmd.size ?? cmd.fontSize) || 18);
        break;
      case 'setFlow':
        reader.setFlow(cmd.flow);
        break;
      case 'clearSelection':
        reader.clearSelection();
        break;
      case 'flush':
        reader.flush();
        break;
      case 'setBookmarks':
        reader.setBookmarks(Array.isArray(cmd.bookmarks) ? cmd.bookmarks : []);
        break;
      case 'setHighlights':
        reader.setHighlights(Array.isArray(cmd.highlights) ? cmd.highlights : []);
        break;
      case 'findHighlights':
        // (Without an answer the app asks again the next time.)
        reader.findHighlights(cmd.passages).then(
          (found) => post({ type: 'highlightsFound', found }),
          () => {},
        );
        break;
      case 'goToFirstMatch': {
        const href = cmd.href;
        reader
          .goToFirstMatch(href, cmd.phrase ?? cmd.q ?? '')
          .then((found) => post({ type: 'matchResult', href, found }))
          .catch(fail);
        break;
      }
      case 'highlightPhrase':
        reader.highlightPhrase(cmd.text).catch(fail);
        break;
      case 'nextSection':
        reader.nextSection().catch(fail);
        break;
      case 'prevSection':
        reader.prevSection().catch(fail);
        break;
      case 'step':
        if (cmd.dir === 1 || cmd.dir === -1) reader.step(cmd.dir).catch(fail);
        break;
      case 'setSpans':
        reader.readAlong.setSpans(
          Array.isArray(cmd.spans) ? cmd.spans : [],
          cmd.granularity ?? 'phrase',
        );
        break;
      case 'highlight': {
        const i = cmd.spanIndex !== undefined ? cmd.spanIndex : cmd.index;
        reader.readAlong.highlight(typeof i === 'number' ? i : null).catch(fail);
        break;
      }
      case 'spokenAt':
        if (typeof cmd.ms === 'number') reader.readAlong.spokenAt(cmd.ms).catch(fail);
        break;
      case 'clearReadAlong':
        reader.readAlong.clear();
        break;
      case 'spanOnScreen': {
        const id = cmd.id;
        post({
          type: 'spanOnScreen',
          onScreen: reader.readAlong.isOnScreen(cmd.spanIndex),
          ...(id !== undefined ? { id } : {}),
        });
        break;
      }
      case 'spanAt': {
        const id = cmd.id;
        reader.readAlong
          .spanAt(cmd.locator ?? null)
          .then((spanIndex) =>
            post({ type: 'spanAt', spanIndex, ...(id !== undefined ? { id } : {}) }),
          )
          .catch(fail);
        break;
      }
    }
  }

  listen(handle);

  document.addEventListener('keydown', (e) => {
    if (e.target !== document.body && e.target !== document.documentElement) return;
    if (reader.flow === 'paginated' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      void reader.turn(e.key === 'ArrowRight' ? 'right' : 'left');
      return;
    }
    const keys: Record<string, [1 | -1, 'page' | 'line']> = {
      ArrowDown: [1, 'line'],
      ArrowUp: [-1, 'line'],
      PageDown: [1, 'page'],
      PageUp: [-1, 'page'],
      ' ': [e.shiftKey ? -1 : 1, 'page'],
    };
    const k = keys[e.key];
    if (!k) return;
    e.preventDefault();
    void reader.scroll(k[0], k[1]);
  });

  if (searchQ && searchHref) {
    reader
      .goToFirstMatch(searchHref, searchQ)
      .then((found) => post({ type: 'matchResult', href: searchHref, found }))
      .catch(() => {});
  }
}

/** Commands also arrive as messages from the page around this one. */
function listen(handle: (command: Command | string) => void) {
  const onMessage = (e: MessageEvent) => {
    const data: unknown = e.data;
    if (typeof data === 'string') {
      if (data.startsWith('{')) handle(data);
    } else if (data && typeof data === 'object' && 'type' in data) handle(data as Command);
  };
  window.addEventListener('message', onMessage);
  // react-native-webview on Android delivers injected messages on `document`.
  document.addEventListener('message', onMessage as EventListener);
}

/** PDFs have a reader of their own, which is only loaded for them. */
async function openPdf(bookUrl: string) {
  // (Commands can come before it is there.)
  const early: { type: string }[] = [];
  let handle = (command: { type: string }): void => {
    early.push(command);
  };
  const receive = (input: Command | string) => {
    try {
      const command = (typeof input === 'string' ? JSON.parse(input) : input) as Command | null;
      if (command && typeof command === 'object') handle(command);
    } catch {
      /* not for us */
    }
  };
  window.carrel = { handle: receive };
  listen(receive);
  try {
    const { startPdf } = await import('./standalone-pdf.js');
    const pdf = startPdf({
      root,
      src: bookUrl,
      params,
      edition,
      start: parseStart(params.get('start')),
      theme,
      fetch: fetchBook,
      assets: window.carrelPhone?.pdfAssets,
      ownBook,
      setPageTheme,
      showStatus,
      post,
    });
    handle = pdf.handle;
    window.carrel.reader = pdf.reader;
    early.forEach(handle);
  } catch {
    const message = 'Can’t load the PDF reader. Try again.';
    showStatus(message);
    post({ type: 'error', message, problem: 'failed' });
  }
}
