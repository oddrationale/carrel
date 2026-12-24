import type { PdfPlace } from './place.js';
import type { PdfFit } from './types.js';

/** Between two pages, and above the first one. */
export const GAP = 12;
/** A page isn't made wider than this by itself: on a big screen the lines would be too long to follow. */
export const COMFORTABLE_WIDTH = 900;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 10;
/** A page isn't shown taller than this many times its width. One that says it is would push the rest out of reach. */
const TALLEST_SHAPE = 100;
/** Browsers can't lay out anything much taller than this, and would show another page than the one asked for. */
export const TALLEST = 15_000_000;

export interface Size {
  width: number;
  height: number;
}

const shape = ({ width, height }: Size) => `${width.toFixed(1)}x${height.toFixed(1)}`;

export interface Box extends Size {
  left: number;
  top: number;
}

/**
 * Where every page goes, one below the other. A page nobody has looked at yet is taken to be like most of
 * the others: asking for the size of each would mean reading pieces from all over the file.
 */
export class PdfLayout {
  readonly #sizes: (Size | undefined)[];
  #usual: Size;
  /** How many pages have each shape. */
  readonly #seen = new Map<string, number>();
  #tops: number[] = [];
  #boxes: Size[] = [];
  width = 0;
  height = 0;
  view: Size = { width: 0, height: 0 };
  fit: PdfFit = 'width';
  zoom = 1;

  constructor(
    readonly pageCount: number,
    /** Until more is known, every page is like this one: the one the book opens at. */
    first: Size,
  ) {
    this.#sizes = Array.from({ length: pageCount });
    this.#usual = first;
  }

  /** The page's own size, in points. */
  sizeOf(page: number): Size {
    return this.#sizes[page - 1] ?? this.#usual;
  }

  knows(page: number): boolean {
    return !!this.#sizes[page - 1];
  }

  /** Returns whether anything moves because of it. */
  learn(page: number, size: Size): boolean {
    if (this.knows(page)) return false;
    const before = this.sizeOf(page);
    const usual = this.#usual;
    this.#sizes[page - 1] = size;
    const times = (this.#seen.get(shape(size)) ?? 0) + 1;
    this.#seen.set(shape(size), times);
    if (times > (this.#seen.get(shape(usual)) ?? 0)) this.#usual = size;
    return shape(before) !== shape(size) || shape(usual) !== shape(this.#usual);
  }

  /** On a phone the page touches the edges; on a wide screen it has a little room. */
  get margin(): number {
    return this.view.width >= 700 ? 16 : 0;
  }

  /** What the page would measure at zoom 1. */
  #fitted({ width, height }: Size): number {
    const room = Math.max(50, this.view.width - this.margin * 2);
    if (this.fit === 'width') return room;
    return Math.min(room, (Math.max(50, this.view.height - GAP * 2) * width) / height);
  }

  /** The zoom to open with: fitted, but not wider than comfortable. */
  comfortableZoom(): number {
    if (this.fit === 'page') return 1;
    return Math.min(1, COMFORTABLE_WIDTH / Math.max(50, this.view.width - this.margin * 2));
  }

  arrange(): void {
    this.#stack();
    const gaps = GAP * (this.pageCount + 1);
    if (this.height <= TALLEST) return;
    this.zoom *= (TALLEST - gaps) / (this.height - gaps);
    this.#stack();
  }

  #stack(): void {
    let y = GAP;
    let widest = 0;
    this.#tops = [];
    this.#boxes = [];
    for (let i = 0; i < this.pageCount; i++) {
      const size = this.sizeOf(i + 1);
      const width = this.#fitted(size) * this.zoom;
      const height = width * Math.min(TALLEST_SHAPE, size.height / size.width);
      this.#tops.push(y);
      this.#boxes.push({ width, height });
      widest = Math.max(widest, width);
      y += height + GAP;
    }
    this.height = y;
    this.width = Math.max(this.view.width, widest + this.margin * 2);
  }

  box(page: number): Box {
    const { width, height } = this.#boxes[page - 1]!;
    return { left: (this.width - width) / 2, top: this.#tops[page - 1]!, width, height };
  }

  /** CSS pixels for one point of this page. */
  scaleOf(page: number): number {
    return this.#boxes[page - 1]!.width / this.sizeOf(page).width;
  }

  /** The page at this height; the space above a page belongs to it. */
  pageAt(y: number): number {
    let low = 0;
    let high = this.pageCount - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.#tops[mid]! + this.#boxes[mid]!.height < y) low = mid + 1;
      else high = mid;
    }
    return low + 1;
  }

  placeAt(y: number): PdfPlace {
    const page = this.pageAt(y);
    const { top, height } = this.box(page);
    return { page, y: Math.min(1, Math.max(0, (y - top) / height)) };
  }

  /** Where to scroll to for a place. The start of a page shows the space above it too. */
  topOf({ page, y }: PdfPlace): number {
    const { top, height } = this.box(page);
    return y > 0 ? top + y * height : top - GAP;
  }

  /** The pages that touch this stretch, first and last. */
  between(from: number, to: number): [number, number] {
    return [this.pageAt(from), this.pageAt(Math.max(from, to))];
  }
}
