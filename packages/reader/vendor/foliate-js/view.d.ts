// [carrel] Hand-written, partial type declarations for the parts of foliate-js
// that packages/reader uses. Not part of upstream foliate-js.

export interface FoliateTocItem {
  label: string
  href: string
  subitems?: FoliateTocItem[] | null
}

export interface FoliateSection {
  id: string
  linear?: string
  size: number
  /** Which side of a spread a fixed-layout page asks for. */
  pageSpread?: 'left' | 'right' | 'center'
  cfi?: string
  load(): Promise<string>
  unload?(): void
  createDocument?(): Promise<Document>
  resolveHref?(href: string): string
}

export interface FoliateResolved {
  index: number
  anchor?: (doc: Document) => Range | Element | number
}

export interface FoliateBook {
  sections: FoliateSection[]
  toc?: FoliateTocItem[]
  landmarks?: { type: string[]; href: string }[]
  metadata?: { title?: unknown; language?: string | string[] } & Record<string, unknown>
  dir?: string
  rendition?: { layout?: string; spread?: string; viewport?: string | { width: number; height: number } }
  /** Fires `data` ({ data, type }, both replaceable) for each document and resource before it is shown */
  transformTarget?: EventTarget
  resolveHref(href: string): FoliateResolved | null
  splitTOCHref(href: string): [string, string | undefined] | string[]
  getTOCFragment(doc: Document, id: string): Element | null
}

export type DrawFunction = (rects: DOMRectList, options?: Record<string, unknown>) => SVGElement

export interface FoliateOverlayer {
  element: SVGSVGElement
  add(key: string, range: Range | ((root: Node) => Range), draw: DrawFunction, options?: Record<string, unknown>): void
  remove(key: string): void
  redraw(): void
}

export interface FoliateContent {
  index: number
  doc: Document
  overlayer?: FoliateOverlayer
}

export interface FoliatePaginator extends HTMLElement {
  setStyles(styles: string | [string, string]): void
  getContents(): FoliateContent[]
  render(): void
  next(distance?: number): Promise<void>
  prev(distance?: number): Promise<void>
  nextSection(): Promise<void>
  prevSection(): Promise<void>
  scrollToAnchor(anchor: Range | Element | number, select?: boolean): Promise<void>
  /** What a swipe ends with: goes on to the nearest page, animated. */
  snap(vx: number, vy: number): void
  /** Show a section; `anchor` (or what it returns for the loaded document) is put at the top. */
  goTo(target: {
    index: number
    anchor?: Range | Element | number | ((doc: Document) => Range | Element | number)
  }): Promise<void>
  /** NB: in scrolled, horizontal-writing mode the scroll delta is taken from `dx`. */
  scrollBy(dx: number, dy: number): void
  /** [carrel] Tells a scroll that hasn't been told yet. Not in fixed layouts, which don't scroll. */
  reportScroll?(): void
  readonly start: number
  readonly end: number
  readonly size: number
  readonly viewSize: number
  readonly scrolled: boolean
}

export interface FoliateRelocateDetail {
  fraction?: number
  section?: { current: number; total: number }
  location?: { current: number; next: number; total: number }
  time?: { section: number; total: number }
  tocItem?: FoliateTocItem | null
  pageItem?: FoliateTocItem | null
  cfi: string
  range?: Range
  /** 'scroll', 'snap' or 'page'; null for a scroll by a key; 'navigation' or none for goTo; 'anchor' after a new layout. */
  reason?: string | null
}

export interface FoliateSearchExcerpt {
  pre: string
  match: string
  post: string
}

export type FoliateSearchResult =
  | 'done'
  | { progress: number }
  | { label: string; subitems: { cfi: string; excerpt: FoliateSearchExcerpt }[] }
  | { cfi: string; excerpt: FoliateSearchExcerpt }

export interface FoliateView extends HTMLElement {
  book: FoliateBook
  renderer: FoliatePaginator
  lastLocation: FoliateRelocateDetail | null
  open(book: FoliateBook | File | Blob | string): Promise<void>
  close(): void
  init(opts: { lastLocation?: string | { fraction: number } | null; showTextStart?: boolean }): Promise<void>
  goTo(target: string | number | { fraction: number }): Promise<FoliateResolved | undefined>
  goToFraction(fraction: number): Promise<void>
  goToTextStart(): Promise<void>
  resolveNavigation(target: string | number | { fraction: number }): FoliateResolved | undefined
  getCFI(index: number, range?: Range): string
  getProgressOf(index: number, range?: Range): { tocItem?: FoliateTocItem | null; pageItem?: FoliateTocItem | null }
  language?: { canonical?: string }
  search(opts: {
    query: string
    index?: number
    matchCase?: boolean
    matchDiacritics?: boolean
    matchWholeWords?: boolean
    draw?: DrawFunction
    drawOptions?: Record<string, unknown>
  }): AsyncGenerator<FoliateSearchResult>
  clearSearch(): void
  next(distance?: number): Promise<void>
  prev(distance?: number): Promise<void>
}

export class ResponseError extends Error {}
export class NotFoundError extends Error {}
export class UnsupportedTypeError extends Error {}
export function makeBook(file: File | Blob | string): Promise<FoliateBook>
export const View: { new (): FoliateView }
