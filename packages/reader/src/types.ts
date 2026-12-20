export type ReaderTheme = 'light' | 'sepia' | 'dark'

/**
 * A place in the book. Mirrors `Locator` in packages/shared (minus `editionId`, which the
 * reader does not know; the caller adds it before saving).
 */
export interface ReaderLocator {
  /** EPUB CFI of the first visible character (collapsed, so it is stable). */
  cfi?: string
  /** Spine href of the section, e.g. `OEBPS/chapter-1.xhtml` (optionally with `#fragment`). */
  href?: string
  /** 0..1 through the whole book (by text size). */
  fraction?: number
}

export interface RelocateEvent {
  locator: { cfi: string; href: string; fraction: number }
  /** 0..1 through the whole book. */
  fraction: number
  /** Calm, display-ready label, e.g. "Chapter 1 · Loomings". */
  chapterLabel: string
  /** The TOC label exactly as the book has it, e.g. "CHAPTER 1. Loomings." */
  chapterTitle: string
  /** About this many minutes left in the current chapter at ~250 wpm (undefined if unknown). */
  minutesLeftInChapter?: number
  sectionIndex: number
  sectionCount: number
}

export interface ReaderTocItem {
  label: string
  href: string
  level: number
}

export interface SearchHit {
  cfi: string
  /** Plain-text excerpt: `pre + match + post`. */
  excerpt: string
  pre: string
  match: string
  post: string
  /** Display-ready chapter label for the hit. */
  chapterLabel: string
  href: string
}

export interface TapEvent {
  /** 0..1 across the reader's width / height. */
  x: number
  y: number
}

export interface ReaderOptions {
  /** URL of the EPUB file. It is fetched with `fetch(bookUrl)`, so it may carry `?t=<token>`. */
  bookUrl: string
  /** Where to open. Omit to open at the start of the text. A saved place shows a margin mark. */
  start?: ReaderLocator | null
  theme?: ReaderTheme
  /** Body text size in px (default 18; line height is 28/18 of it). */
  fontSize?: number
  onRelocate?(e: RelocateEvent): void
  onToc?(items: ReaderTocItem[]): void
  onReady?(info: { title: string; sectionCount: number }): void
  onError?(error: Error): void
  /** A tap on the text that wasn't a link or a selection (apps use it to toggle their chrome). */
  onTap?(e: TapEvent): void
  /** Override the `fetch` used to download the book (e.g. to add headers). */
  fetch?: typeof fetch
}

export interface GoToOptions {
  /** Draw the search-hit mark (tonal fill + accent underline) on the target. */
  highlight?: boolean
}

export interface ReaderHandle {
  /** Resolves once the book is open and the first place is shown. */
  readonly ready: Promise<void>
  goTo(target: ReaderLocator | string, opts?: GoToOptions): Promise<void>
  /** Search the whole book. Hits arrive section by section. */
  search(query: string): AsyncIterable<SearchHit>
  /**
   * Open a search hit given by the server (a section href + a phrase from the passage):
   * finds the phrase in that section, scrolls to it and marks it. Falls back to the section
   * start if the phrase can't be found. Resolves to whether the phrase was found.
   */
  goToFirstMatch(href: string, phrase: string): Promise<boolean>
  /** Mark a phrase in the current section without moving (first match). */
  highlightPhrase(text: string): Promise<boolean>
  clearHighlights(): void
  setTheme(theme: ReaderTheme): void
  setFontSize(px: number): void
  nextSection(): Promise<void>
  prevSection(): Promise<void>
  /** Scroll by a page or three lines; continues into the next/previous section at the edges. */
  scroll(direction: 1 | -1, unit?: 'page' | 'line'): Promise<void>
  /** The last reported place, if any. */
  readonly location: RelocateEvent | null
  readonly toc: ReaderTocItem[]
  destroy(): void
}
