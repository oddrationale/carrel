import type { HighlightColorName } from '@carrel/ui-tokens';

export type ReaderTheme = 'light' | 'sepia' | 'dark';

/** scrolled: one continuous column per section. paginated: one page (two on wide screens) at a time. */
export type ReaderFlow = 'scrolled' | 'paginated';

/**
 * reflowable: text laid out by the reader. fixed: the book's own pages (picture books, comics), shown whole;
 * text size and flow don't apply.
 */
export type ReaderLayout = 'reflowable' | 'fixed';

/**
 * A place in the book. Mirrors `Locator` in packages/shared (minus `editionId`, which the
 * reader does not know; the caller adds it before saving).
 */
export interface ReaderLocator {
  /** EPUB CFI of the first visible character (collapsed, so it is stable). */
  cfi?: string;
  /** Spine href of the section, e.g. `OEBPS/chapter-1.xhtml` (optionally with `#fragment`). */
  href?: string;
  /** 0..1 through the whole book (by text size). */
  fraction?: number;
  /** Paragraph index in `href`, numbered as the server's `text_segments.para`. It counts when there is no `cfi`. */
  para?: number;
}

export interface RelocateEvent {
  /** (`para`: not in a fixed layout, which has no text to count.) */
  locator: { cfi: string; href: string; fraction: number; para?: number };
  /** 0..1 through the whole book. */
  fraction: number;
  /** Calm, display-ready label, e.g. "Chapter 1 · Loomings". */
  chapterLabel: string;
  /** The TOC label exactly as the book has it, e.g. "CHAPTER 1. Loomings." */
  chapterTitle: string;
  /** About this many minutes left in the current chapter at ~250 wpm (undefined if unknown). */
  minutesLeftInChapter?: number;
  sectionIndex: number;
  sectionCount: number;
  /**
   * The person moved here: they scrolled, turned a page or went somewhere, or read-along took them. False
   * when the book was only opened, a search hit is being shown, or the page is laid out again (another
   * size, the phone turned): that isn't reading, so it is nothing to save.
   */
  moved: boolean;
}

export interface ReaderTocItem {
  label: string;
  href: string;
  level: number;
}

export interface SearchHit {
  cfi: string;
  /** Plain-text excerpt: `pre + match + post`. */
  excerpt: string;
  pre: string;
  match: string;
  post: string;
  /** Display-ready chapter label for the hit. */
  chapterLabel: string;
  href: string;
}

export interface TapEvent {
  /** 0..1 across the reader's width / height. */
  x: number;
  y: number;
}

/** Text the reader selected in the book. */
export interface SelectionEvent {
  /** The selected text, at most 5,000 characters. */
  text: string;
  /** Where the selection starts. */
  cfi: string;
  href: string;
  /**
   * Where it is on the screen, 0..1 across the reader: from its first line's `top` to its last line's `bottom`
   * and `right`. Only the lines that can be seen count; not given when there are none.
   */
  at?: { top: number; bottom: number; right: number };
  /** What a highlight of it keeps, besides the text. Not in a fixed layout, where none can be drawn yet. */
  highlight?: {
    /** The exact range. */
    locator: { cfi: string };
    /** The 50 characters around it, to find it again in another file. */
    before: string;
    after: string;
    /** Of its start: how far through the book, and the chapter. */
    fraction: number;
    label: string;
  };
}

/** A highlight, as far as the reader needs it to draw it. */
/** In parts of the page as it is shown, 0..1 from its top left. */
export interface HighlightArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** `cfi`: its exact range in an EPUB. In a PDF it is one or more areas of a page. */
export type ReaderHighlight = {
  id: string;
  color: HighlightColorName;
  /** Has a note: a small sign in the margin shows it. */
  note: boolean;
} & ({ cfi: string } | { page: number; areas: HighlightArea[] });

/** The text of a highlight, as it was selected in another file of the book. */
export interface Passage {
  id: string;
  text?: string | null | undefined;
  before?: string | null | undefined;
  after?: string | null | undefined;
  /** How far through the book it was. */
  fraction: number;
}

/** Where it is in this file. Null: it isn't in it. */
export interface FoundHighlight<Locator> {
  id: string;
  place: { locator: Locator; fraction: number; label: string } | null;
}

/** What one read-along span covers: a phrase (part of a paragraph) or a whole paragraph. */
export type ReadAlongGranularity = 'phrase' | 'paragraph';

/**
 * One timed piece of narration, as the server's alignment gives it. The text it covers is
 * addressed the way the server stores the book's text (`text_segments`): a spine item and the
 * index of a paragraph in it, counted exactly as `extractParagraphs` in
 * apps/server/src/worker/epub.ts counts them (see src/paragraphs.ts).
 */
export interface ReadAlongSpan {
  /** Spine item href as the server stores it, a path in the EPUB zip, e.g. `epub/text/chapter-1.xhtml`. */
  href: string;
  /** 0-based paragraph index within that spine item (`text_segments.para`). */
  para: number;
  /**
   * Character offsets into that paragraph's text, as the server extracted it (whitespace runs
   * collapsed to one space, trimmed). UTF-16 code units, `end` exclusive. Absent = the whole paragraph.
   */
  start?: number;
  end?: number;
  /** Where the span is in the audio, in ms. */
  startMs: number;
  endMs: number;
}

export interface ReadAlongSeekEvent {
  /** Index into the spans given to `readAlong.setSpans`. */
  spanIndex: number;
}

export interface ReadAlongHandle {
  /**
   * Turn read-along on with these spans (in audio order); replaces any earlier ones. While spans are
   * set, a tap on a paragraph that has a span emits `onReadAlongSeek` instead of `onTap`.
   */
  setSpans(spans: ReadAlongSpan[], granularity: ReadAlongGranularity): void;
  /**
   * Show span `index` as the spoken text (tint + margin rule), or nothing (`null`). Goes to the
   * span's section and keeps the span in view, unless the reader scrolled or turned a page in the
   * last 4 seconds (then it only draws, if the span is on screen; the page follows again on a later call).
   */
  highlight(index: number | null): Promise<void>;
  /**
   * The audio is at `ms`. Call it a few times a second while it plays: when the highlighted span goes on
   * past the page, the reader moves on as the voice gets there (judged by how far into the span it is).
   */
  spokenAt(ms: number): Promise<void>;
  /**
   * The first span at or after a place (default: the current reading place), i.e. the span to
   * start the audio from. `null` if no span is at or after it.
   */
  spanAt(locator?: ReaderLocator | string | null): Promise<number | null>;
  /** The text span `index` covers, as the reader finds it in the book (normalised whitespace). */
  textOf(index: number): Promise<string | null>;
  /** Whether any of span `index` is on the page as it is scrolled now. */
  isOnScreen(index: number): boolean;
  /** Remove the spans and the highlight; taps are taps again. */
  clear(): void;
  /** Whether spans are set. */
  readonly active: boolean;
  /** The highlighted span, if any. */
  readonly current: number | null;
}

export interface ReaderOptions {
  /** URL of the EPUB file. It is fetched with `fetch(bookUrl)`. */
  bookUrl: string;
  /** Where to open, possibly while it is still being looked up. Omit to open at the start of the text. */
  start?: ReaderLocator | null | Promise<ReaderLocator | null>;
  theme?: ReaderTheme;
  /** Body text size in px (default 18; line height is 28/18 of it). */
  fontSize?: number;
  /** Default 'scrolled'. */
  flow?: ReaderFlow;
  onRelocate?(e: RelocateEvent): void;
  onToc?(items: ReaderTocItem[]): void;
  onReady?(info: { title: string; sectionCount: number; layout: ReaderLayout }): void;
  onError?(error: Error): void;
  /**
   * A tap on the text that wasn't a link or a selection (apps use it to toggle their chrome). In the
   * paginated flow, taps near the left and right edges turn the page instead.
   */
  onTap?(e: TapEvent): void;
  /** A tap on a highlight, where a tap would otherwise be told as `onTap`. */
  onHighlight?(id: string): void;
  /** Text was selected or has moved on the screen, or (`null`) the selection went away. */
  onSelect?(e: SelectionEvent | null): void;
  /** While read-along is on: a tap on a paragraph asks for the audio to jump to this span. */
  onReadAlongSeek?(e: ReadAlongSeekEvent): void;
  /**
   * A part of the book was put on screen, in a document of its own. For small adjustments to how it takes
   * touches; changing its text would break saved places. The Android app's page doesn't use it.
   */
  onSection?(doc: Document): void;
  /**
   * The ids of the bookmarks that are on the page, in the order they were given. Told after `setBookmarks`
   * and whenever a move or another layout changes them.
   */
  onBookmarks?(here: string[]): void;
  /** Override the `fetch` used to download the book (e.g. to add headers). */
  fetch?: typeof fetch;
}

/**
 * A bookmark, as far as the reader needs it to say whether it is on the page: its place in an EPUB
 * (`cfi`) or in a PDF (`href`).
 */
export interface ReaderBookmark {
  id: string;
  cfi?: string;
  href?: string;
}

export interface GoToOptions {
  /** Draw the search-hit mark (tonal fill + accent underline) on the target. */
  highlight?: boolean;
}

export interface ReaderHandle {
  /** Resolves once the book is open and the first place is shown. */
  readonly ready: Promise<void>;
  goTo(target: ReaderLocator | string, opts?: GoToOptions): Promise<void>;
  /** Search the whole book, until `signal` ends it. Hits arrive section by section. */
  search(query: string, signal?: AbortSignal): AsyncIterable<SearchHit>;
  /**
   * Open a search hit given by the server (a section href + a phrase from the passage):
   * finds the phrase in that section, scrolls to it and marks it. Falls back to the section
   * start if the phrase can't be found. Resolves to whether the phrase was found.
   */
  goToFirstMatch(href: string, phrase: string): Promise<boolean>;
  /** Tells the last scroll now, if it hasn't been told yet. Call it before the reader goes away or is hidden. */
  flush(): void;
  /** Mark a phrase in the current section without moving (first match). */
  highlightPhrase(text: string): Promise<boolean>;
  clearHighlights(): void;
  /** The book's bookmarks, to hear which are on the page (`onBookmarks`). Replaces any earlier ones. */
  setBookmarks(bookmarks: ReaderBookmark[]): void;
  /** The book's highlights, to draw them. Replaces any earlier ones. The last is on top, and gets the tap. */
  setHighlights(highlights: ReaderHighlight[]): void;
  /** Look through the whole book for highlights from another file of it. Fails when not all of it can be read. */
  findHighlights(passages: Passage[]): Promise<FoundHighlight<{ cfi: string }>[]>;
  setTheme(theme: ReaderTheme): void;
  setFontSize(px: number): void;
  /** Always `paginated` for a book with a fixed layout. */
  readonly flow: ReaderFlow;
  /** Switch between scrolling and pages; the place stays. Does nothing for a fixed layout. */
  setFlow(flow: ReaderFlow): void;
  clearSelection(): void;
  nextSection(): Promise<void>;
  prevSection(): Promise<void>;
  /** Scroll by a page or three lines (always a page when paginated); continues into the next/previous section at the edges. */
  scroll(direction: 1 | -1, unit?: 'page' | 'line'): Promise<void>;
  /** A screen or a page on (1) or back. Unlike `scroll`, one asked for while the page moves follows it. */
  step(direction: 1 | -1): Promise<void>;
  /** Paginated: turn to the page on this side (in a right-to-left book the next one is on the left). */
  turn(side: 'left' | 'right'): Promise<void>;
  /** The last reported place, if any. */
  readonly location: RelocateEvent | null;
  readonly toc: ReaderTocItem[];
  /** Read-along with an aligned audiobook: spans, the spoken highlight, tap to seek. */
  readonly readAlong: ReadAlongHandle;
  destroy(): void;
}
