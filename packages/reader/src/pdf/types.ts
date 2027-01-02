import type {
  FoundHighlight,
  GoToOptions,
  HighlightArea,
  Passage,
  ReaderBookmark,
  ReaderHighlight,
  ReaderLocator,
  ReaderTheme,
  ReaderTocItem,
  RelocateEvent,
  SearchHit,
  SelectionEvent,
  TapEvent,
} from '../types.js';

/** width: each page as wide as the screen. page: each page whole on the screen. */
export type PdfFit = 'width' | 'page';

/** On dark paper: leave pictures and scanned pages as they are (only dimmed), or turn them dark too. */
export type PdfPictures = 'keep' | 'invert';

/** Why a PDF can't be shown (or, for `connection` and `signed-out`, can't be shown right now). */
export type PdfProblem =
  | 'password'
  | 'damaged'
  | 'missing'
  | 'connection'
  | 'signed-out'
  /** More than this reader (or this device) can take. */
  | 'too-large'
  /** Something other than the file: a part of Carrel didn't load. */
  | 'failed';

export interface PdfRelocateEvent extends Omit<RelocateEvent, 'locator'> {
  /** `href` is `#page=12&y=0.25` (see place.ts). There is no CFI. */
  locator: { href: string; fraction: number };
  /** The page being read, from 1. */
  page: number;
  pageCount: number;
}

/** As for an EPUB, but a highlight is on one page: the first one with selected text. */
export interface PdfSelectionEvent extends Pick<SelectionEvent, 'text' | 'at'> {
  highlight: Omit<NonNullable<SelectionEvent['highlight']>, 'locator'> & {
    locator: { page: number; areas: HighlightArea[] };
  };
}

/** As for an EPUB. `href` names the page and the words on it, and `chapterLabel` is the page. */
export type PdfSearchHit = Omit<SearchHit, 'cfi'>;

export interface PdfTocItem extends ReaderTocItem {
  /** Missing until it has been looked up, and for an entry that leads nowhere. */
  page?: number;
}

export interface PdfZoomEvent {
  fit: PdfFit;
  /** Compared with the fit: 1 is exactly fitted. */
  zoom: number;
  /** Compared with the page's own size, as other PDF apps say it. */
  percent: number;
}

export interface PdfAssets {
  /** An address of the worker that this page may start it from. */
  worker(): Promise<string>;
  /** What is in this file of dist/pdfjs-<version>/, such as "cmaps/Adobe-Japan1-UCS2.bcmap". */
  read(name: string): Promise<Uint8Array<ArrayBuffer>>;
}

export interface PdfReaderOptions {
  /** The PDF's address. Only the parts that are needed are fetched, when the server answers Range requests. */
  bookUrl: string;
  /** Where this package's dist/ is served, such as `/reader/`: PDF.js loads its worker and fonts from there. */
  assetsUrl: string;
  /** Instead of `assetsUrl`, when there is no server to load them from. */
  assets?: PdfAssets;
  /** The file is on this device, so it can be read whether there is a network or not. */
  local?: boolean;
  /** Where to open, possibly while it is still being looked up. Omit to open at the first page. */
  start?: ReaderLocator | null | Promise<ReaderLocator | null>;
  theme?: ReaderTheme;
  pictures?: PdfPictures;
  /** Default: as wide as the screen, but no wider than is comfortable to read. */
  fit?: PdfFit;
  onRelocate?(e: PdfRelocateEvent): void;
  /** Every move at once, many times a second while they scroll. `onRelocate` comes a few times a second. */
  onMove?(e: PdfRelocateEvent): void;
  /** Once with the titles, and again when it is known which page each is on. */
  onToc?(items: PdfTocItem[]): void;
  /**
   * The ids of the bookmarks on the page being read, in the order they were given. Told after
   * `setBookmarks` and whenever that changes.
   */
  onBookmarks?(here: string[]): void;
  onReady?(info: { pageCount: number }): void;
  onError?(error: Error & { problem: PdfProblem }): void;
  /** A tap on the page that wasn't on a link and isn't the first of two. */
  onTap?(e: TapEvent): void;
  /** Text was selected (told again when it moves), and null when it no longer is. */
  onSelect?(e: PdfSelectionEvent | null): void;
  /** A tap on a highlight, instead of `onTap`. */
  onHighlight?(id: string): void;
  onZoom?(e: PdfZoomEvent): void;
  /**
   * A link in the PDF was followed, or a search hit: where the reader was, to offer the way back. `hit`: the page of
   * the hit. From one hit to the next it stays the place from before the first.
   */
  onFollow?(from: PdfRelocateEvent, hit?: number): void;
  /** Someone wants the file itself, because a picture in it is too large to show. Omit to not offer it. */
  onDownload?(): void;
  fetch?: typeof fetch;
  /** Called when the address stops working (a signed link runs out): resolves to a new one. */
  renewUrl?(): Promise<string>;
}

export interface PdfReaderHandle {
  /** Resolves once the first place is shown. */
  readonly ready: Promise<void>;
  /**
   * A saved place, `#page=12`, an entry of the contents list, or a fraction. With `highlight`, the `href` of a search
   * hit: marks it, and that isn't reading (`moved` is false).
   */
  goTo(target: ReaderLocator | string, opts?: GoToOptions): Promise<void>;
  goToPage(page: number): Promise<void>;
  /** Search the whole book, page by page. A new search ends the one before. */
  search(query: string, signal?: AbortSignal): AsyncIterable<PdfSearchHit>;
  /** False when a search has gone through the whole book and no page had text. */
  readonly hasText: boolean;
  /** Takes the mark of a search hit away. */
  clearHighlights(): void;
  /** The book's bookmarks, to hear which are on the page (`onBookmarks`). Replaces any earlier ones. */
  setBookmarks(bookmarks: ReaderBookmark[]): void;
  /** All the book's highlights: the last is on top. Replaces any earlier ones. */
  setHighlights(highlights: ReaderHighlight[]): void;
  /** As for an EPUB. The text has to be on one page. */
  findHighlights(
    passages: Passage[],
  ): Promise<FoundHighlight<{ page: number; areas: HighlightArea[] }>[]>;
  setTheme(theme: ReaderTheme): void;
  setPictures(pictures: PdfPictures): void;
  setFit(fit: PdfFit): void;
  zoomBy(factor: number): void;
  readonly zoom: PdfZoomEvent;
  /** By a screen or by three lines. */
  scroll(direction: 1 | -1, unit?: 'page' | 'line'): void;
  /** To the next or previous page; sideways when the page is wider than the screen. */
  turn(side: 'left' | 'right'): void;
  clearSelection(): void;
  /** Gives the pages the keyboard. */
  focus(): void;
  /** Tells the last move now, if it hasn't been told yet. Call it before the reader goes away or is hidden. */
  flush(): void;
  readonly location: PdfRelocateEvent | null;
  readonly toc: PdfTocItem[];
  readonly pageCount: number;
  destroy(): void;
}
