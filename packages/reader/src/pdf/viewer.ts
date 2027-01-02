import { highlightAt } from '../marks.js';
import type { HighlightArea, ReaderTheme, TapEvent } from '../types.js';
import { MAX_ZOOM, MIN_ZOOM, PdfLayout, type Size, TALLEST } from './layout.js';
import { type PageContext, PdfPage } from './page.js';
import { type PdfPlace, fractionOf } from './place.js';
import { pdfCss } from './styles.js';
import type { PdfFit, PdfZoomEvent } from './types.js';

/** Two taps closer together than this are a double tap. */
const DOUBLE_TAP_MS = 280;
const DOUBLE_TAP_ZOOM = 2.5;
/** Scrolling faster than this many screens a second: pages would be gone before they are drawn. */
const FLING = 4;

export interface ViewerOptions extends Pick<
  PageContext,
  'pdfjs' | 'doc' | 'look' | 'highlightsOn' | 'hitOn' | 'onDest' | 'onAction' | 'onDownload'
> {
  root: HTMLElement;
  pageCount: number;
  /** What a page looks like until it is known: the size of the one to open at. */
  size: Size;
  /** Not given: as wide as the screen, but not wider than is comfortable. */
  fit?: PdfFit;
  small: boolean;
  /**
   * The person moved: scrolled, or went somewhere. Zooming isn't moving. `rest`: it is what was left of a
   * scroll from before `halt`.
   */
  onMove(rest?: boolean): void;
  /** A wheel, finger, key or the scroll bar: they are moving by themselves now. */
  onInput(): void;
  /** The pages were laid out again, so another one may be in view, without the reader moving. */
  onArrange(): void;
  onTap(e: TapEvent): void;
  onHighlight(id: string): void;
  onZoom(e: PdfZoomEvent): void;
  /** Between two things to draw. `idle`: nothing is left to draw. */
  onBreak(idle: boolean): void;
}

const isSelecting = () => {
  const selection = getSelection();
  return !!selection && !selection.isCollapsed;
};

/** The scrolling pages: where they go, which of them exist, and in what order they are drawn. */
export class PdfViewer {
  readonly el = document.createElement('div');
  readonly layout: PdfLayout;
  readonly #inner = document.createElement('div');
  readonly #late = document.createElement('div');
  readonly #pages = new Map<number, PdfPage>();
  readonly #stop = new AbortController();
  readonly #ctx: PageContext;
  readonly #resize: ResizeObserver;
  /**
   * What is at the top of the screen. This is the truth, not the scroll position: the size of the screen,
   * the zoom and the pages above change under it, and none of that is the reader moving.
   */
  #place: PdfPlace = { page: 1, y: 0 };
  /**
   * How far they have read: where they last scrolled or went. Zooming or another fit can put something else
   * at the top of the screen, but nobody has read on (or back) by that.
   */
  #reading = { place: this.#place, end: false, page: 1 };
  /** Where the scroll position was put for it. */
  #put = 0;
  /** Only the fit was chosen, so the zoom follows the screen. */
  #comfortable: boolean;
  #frame = 0;
  #busy = false;
  #drawing: PdfPage | null = null;
  #lastScroll = { top: 0, at: 0 };
  /** When they last scrolled. (The scroll to where a jump put them isn't one of theirs.) */
  #movedAt = -Infinity;
  /** When a key last made it scroll. */
  #pushedAt = -Infinity;
  /** Where the last step by a screen is scrolling to, while it may still be on the way. */
  #heading: { top: number; until: number } | null = null;
  #restUntil = 0;
  /** The last turn of the wheel, and whether it goes on by itself from before `halt` (a touchpad's does). */
  #wheel = { at: -Infinity, by: 0, coasting: false };
  #speed = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #tapTimer: ReturnType<typeof setTimeout> | undefined;
  #lastTap: { at: number; x: number; y: number } | null = null;
  #touch = false;
  /** Something was selected when they touched the page. A tap then puts that away, and opens no highlight. */
  #hadSelection = false;
  #shown = false;

  constructor(private readonly opts: ViewerOptions) {
    const { signal } = this.#stop;
    this.#ctx = {
      pdfjs: opts.pdfjs,
      doc: opts.doc,
      look: opts.look,
      highlightsOn: opts.highlightsOn,
      hitOn: opts.hitOn,
      onDest: opts.onDest,
      onAction: opts.onAction,
      onDownload: opts.onDownload,
      maxDensity: opts.small ? 2 : 3,
      maxPixels: opts.small ? 4_000_000 : 8_000_000,
      maxDetailPixels: opts.small ? 4_000_000 : 16_000_000,
      thrifty: opts.small,
      onSize: (page, size) => {
        this.#learnInView(page, size);
      },
    };
    this.layout = new PdfLayout(opts.pageCount, opts.size);
    this.layout.fit = opts.fit ?? 'width';
    this.#comfortable = !opts.fit;

    const style = document.createElement('style');
    style.textContent = pdfCss;
    this.el.className = 'carrel-pdf';
    this.el.tabIndex = 0;
    this.el.setAttribute('role', 'document');
    this.#inner.className = 'pages';
    this.#late.className = 'carrel-pdf-late';
    this.#late.setAttribute('role', 'status');
    this.#late.hidden = true;
    this.el.append(style, this.#inner);
    opts.root.append(this.el, this.#late);

    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      listener: (e: HTMLElementEventMap[K]) => void,
      options: AddEventListenerOptions = {},
    ) => this.el.addEventListener(type, listener, { signal, ...options });
    on('scroll', () => this.#onScroll(), { passive: true });
    on('click', (e) => this.#onClick(e));
    on('pointerdown', (e) => {
      this.#touch = e.pointerType !== 'mouse';
      this.#hadSelection = isSelecting();
      // (On the element itself, but not on what is in it: the scroll bar.)
      const box = this.el.getBoundingClientRect();
      const { clientWidth, clientHeight } = this.el;
      if (e.clientX - box.left > clientWidth || e.clientY - box.top > clientHeight) this.#input();
    });
    on('wheel', (e) => this.#onWheel(e), { passive: false });
    on('touchstart', (e) => this.#onTouchStart(e), { passive: false });
    on('touchmove', (e) => this.#onTouchMove(e), { passive: false });
    const lifted = () => this.#pinch?.distance && this.#endPinch();
    on('touchend', lifted);
    on('touchcancel', lifted);
    // Safari's own pinch, which would enlarge the whole app.
    this.el.addEventListener('gesturestart', (e) => e.preventDefault(), { signal });
    addEventListener(
      'pointerup',
      () =>
        this.el.querySelectorAll('.selecting').forEach((el) => el.classList.remove('selecting')),
      { signal },
    );
    // A page isn't drawn while nobody can see it.
    document.addEventListener('visibilitychange', () => this.#update(), { signal });
    this.#resize = new ResizeObserver(() => this.#measure());
    this.setTheme(opts.look().theme);
    this.#arrange();
    this.#measure();
  }

  // ---- places

  /** Where they are in the book. */
  get place(): PdfPlace {
    return this.#reading.place;
  }

  get fraction(): number {
    const { place, end } = this.#reading;
    return end ? 1 : fractionOf(place, this.layout.pageCount);
  }

  #read(place: PdfPlace): void {
    this.#place = place;
    // At the very end nothing is left below.
    const { scrollTop, clientHeight } = this.el;
    const end = scrollTop > 0 && scrollTop + clientHeight >= this.layout.height - 4;
    this.#reading = { place, end, page: this.page };
  }

  /** They have scrolled. Also asked before leaving: the browser tells it a little later than it happens. */
  settle(): void {
    const { scrollTop, clientHeight } = this.el;
    // (Taken out of the page or hidden, it is at 0, but nobody went there.)
    if (!this.#shown || this.#pinch || !clientHeight) return;
    if (Math.abs(scrollTop - this.#put) <= 1.5) return;
    this.#put = scrollTop;
    this.#read(this.layout.placeAt(scrollTop));
    const now = performance.now();
    this.#movedAt = now;
    const rest = now < this.#restUntil;
    if (rest) this.#restUntil = now + 150;
    this.opts.onMove(rest);
  }

  /** Whatever was still going on, from here on it is them. */
  #input(): void {
    this.#restUntil = 0;
    this.#wheel.coasting = false;
    this.#heading = null;
    this.opts.onInput();
  }

  /** Stops a scroll that is still going on by itself. The browser may still tell the last of it afterwards. */
  halt(): void {
    this.#heading = null;
    this.settle();
    const now = performance.now();
    if (now - Math.max(this.#movedAt, this.#pushedAt) < 300) this.#restUntil = now + 300;
    this.#wheel.coasting = now - this.#wheel.at < 150;
    this.el.scrollTo({ top: this.el.scrollTop, behavior: 'instant' });
  }

  /** The page being read: the first one of which at least half is on screen, or else most of the screen. */
  get page(): number {
    const { scrollTop, clientHeight } = this.el;
    if (!clientHeight) return this.#reading.page;
    const [first, last] = this.layout.between(scrollTop + 2, scrollTop + clientHeight);
    let best = first;
    let most = 0;
    for (let page = first; page <= last; page++) {
      const { top, height } = this.layout.box(page);
      const shown = Math.min(top + height, scrollTop + clientHeight) - Math.max(top, scrollTop);
      if (shown >= height / 2) return page;
      if (shown > most) [best, most] = [page, shown];
    }
    return best;
  }

  /**
   * The size of a page near the screen, while someone may be scrolling. Setting the scroll position stops
   * that, so it is left alone unless something above the screen has moved.
   */
  #learnInView(page: number, size: Size): void {
    const { layout, el } = this;
    const { scrollTop } = el;
    // (The news of a scroll comes a little later than the scroll.)
    const moved = Math.abs(scrollTop - this.#put) > 1.5;
    const place = moved ? layout.placeAt(scrollTop) : this.#place;
    const before = layout.topOf(place);
    if (!layout.learn(page, size)) return;
    this.#arrange(false);
    if (!this.#shown || this.#pinch) return;
    const now = layout.topOf(place);
    const to = moved ? scrollTop + now - before : Math.max(0, now);
    // (It can also have moved because there is less below.)
    if (Math.abs(to - el.scrollTop) > 1) el.scrollTop = to;
    if (moved) {
      this.#read(place);
      this.opts.onMove();
    }
    if (moved || Math.abs(el.scrollTop - scrollTop) > 1) this.#put = el.scrollTop;
    this.#update();
    this.opts.onArrange();
  }

  /** From now on pages are drawn and moves are told. */
  show(place: PdfPlace): void {
    this.#shown = true;
    this.goTo(place);
    this.#resize.observe(this.el);
  }

  goTo(place: PdfPlace): void {
    this.#heading = null;
    this.#place = place;
    this.#putBack();
    this.#read(place);
    this.#speed = 0;
    this.#update();
  }

  /**
   * To something on a page: with the top of the page, or if that is too far away with it in the middle of the screen.
   * So the page it is on is also the one being read.
   */
  goToArea(page: number, { x, y }: HighlightArea): void {
    const { layout, el } = this;
    const box = layout.box(page);
    const middle = layout.topOf({ page, y }) - el.clientHeight / 2;
    const isWhole = box.height <= el.clientHeight;
    this.goTo(isWhole || middle <= box.top ? { page, y: 0 } : layout.placeAt(middle));
    // (Zoomed in, it can be beside the screen.)
    const left = box.left + x * box.width;
    if (left < el.scrollLeft || left > el.scrollLeft + el.clientWidth * 0.75)
      el.scrollLeft = left - el.clientWidth / 4;
  }

  #putBack(): void {
    this.el.scrollTop = Math.max(0, this.layout.topOf(this.#place));
    this.#put = this.el.scrollTop;
  }

  #onScroll(): void {
    const { scrollTop } = this.el;
    const now = performance.now();
    const since = Math.max(1, now - this.#lastScroll.at);
    const screens = Math.abs(scrollTop - this.#lastScroll.top) / Math.max(1, this.el.clientHeight);
    this.#speed = since > 400 ? 0 : (screens / since) * 1000;
    this.#lastScroll = { top: scrollTop, at: now };
    if (!this.#shown || this.#pinch) return;
    this.settle();
    this.#frame ||= requestAnimationFrame(() => {
      this.#frame = 0;
      this.#update();
    });
  }

  // ---- sizes

  #measure(): void {
    const { clientWidth: width, clientHeight: height } = this.el;
    if (!width || !height) return;
    if (this.layout.view.width === width && this.layout.view.height === height) return;
    this.layout.view = { width, height };
    if (this.#comfortable) this.layout.zoom = this.layout.comfortableZoom();
    this.#arrange();
    this.opts.onZoom(this.zoom);
  }

  /** Puts the pages where they belong, and (unless told not to) the place back to the top of the screen. */
  #arrange(keepPlace = true): void {
    // (Not when `#learnInView` moves things a little during a scroll: that passes false.)
    if (keepPlace) this.#heading = null;
    const { layout } = this;
    layout.arrange();
    this.#inner.style.width = `${layout.width}px`;
    this.#inner.style.height = `${layout.height}px`;
    for (const page of this.#pages.values())
      page.place(layout.box(page.number), layout.scaleOf(page.number));
    if (!keepPlace || !this.#shown || this.#pinch) return;
    this.#putBack();
    this.#update();
    this.opts.onArrange();
  }

  get zoom(): PdfZoomEvent {
    const { fit, zoom } = this.layout;
    const scale = this.layout.scaleOf(this.#place.page);
    return { fit, zoom, percent: Math.round((scale / (96 / 72)) * 100) };
  }

  setFit(fit: PdfFit): void {
    this.#comfortable = false;
    this.layout.fit = fit;
    this.layout.zoom = 1;
    // A page that is to be seen whole starts at its top.
    this.#place = fit === 'page' ? { page: this.page, y: 0 } : this.#reading.place;
    this.#arrange();
    this.el.scrollLeft = (this.layout.width - this.el.clientWidth) / 2;
    this.opts.onZoom(this.zoom);
    this.opts.onArrange();
  }

  #limit(zoom: number): number {
    const tallest = (TALLEST / this.layout.height) * this.layout.zoom;
    return Math.min(MAX_ZOOM, tallest, Math.max(MIN_ZOOM, zoom));
  }

  /** `x` and `y`: what stays where it is, in pixels from the corner of the view. Default: the middle. */
  setZoom(zoom: number, x = this.el.clientWidth / 2, y = this.el.clientHeight / 2): void {
    this.#zoomAt(zoom, { left: this.el.scrollLeft + x, top: this.el.scrollTop + y }, x, y);
  }

  /** Zooms so that this point of the pages is at `x` and `y` in the view. */
  #zoomAt(zoom: number, point: { left: number; top: number }, x: number, y: number): void {
    this.#heading = null;
    const { layout, el } = this;
    const page = layout.pageAt(point.top);
    const old = layout.box(page);
    const across = (point.left - old.left) / old.width;
    const down = (point.top - old.top) / old.height;
    this.#comfortable = false;
    layout.zoom = this.#limit(zoom);
    if (Math.abs(layout.zoom - 1) < 0.02) layout.zoom = 1;
    this.#arrange(false);
    const box = layout.box(page);
    el.scrollLeft = box.left + across * box.width - x;
    el.scrollTop = box.top + down * box.height - y;
    this.#put = el.scrollTop;
    this.#place = layout.placeAt(el.scrollTop);
    this.#update();
    this.opts.onZoom(this.zoom);
    this.opts.onArrange();
  }

  // ---- moving by a step

  scroll(direction: 1 | -1, unit: 'page' | 'line'): void {
    const { layout } = this;
    if (unit === 'page' && layout.fit === 'page' && layout.zoom <= 1) return this.step(direction);
    const now = performance.now();
    const { scrollTop, scrollHeight, clientHeight } = this.el;
    // A second step before the first has arrived goes on from where that one was going.
    const heading = this.#heading && now < this.#heading.until ? this.#heading.top : scrollTop;
    this.#input();
    this.#pushedAt = now;
    const top = heading + direction * (unit === 'page' ? clientHeight * 0.9 : 84);
    const within = Math.max(0, Math.min(scrollHeight - clientHeight, top));
    if (unit === 'page') this.#heading = { top: within, until: now + 600 };
    this.el.scrollTo({
      top: within,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }

  step(direction: 1 | -1): void {
    this.#input();
    const page = this.page + direction;
    if (page < 1 || page > this.layout.pageCount) {
      this.el.scrollTop = direction > 0 ? this.layout.height : 0;
      return;
    }
    this.goTo({ page, y: 0 });
    this.opts.onMove();
  }

  turn(side: 'left' | 'right'): void {
    const { scrollLeft, scrollWidth, clientWidth } = this.el;
    const right = side === 'right';
    const room = right ? scrollWidth - clientWidth - scrollLeft : scrollLeft;
    if (room > 2)
      this.el.scrollBy({ left: (right ? 1 : -1) * clientWidth * 0.8, behavior: 'smooth' });
    else this.step(right ? 1 : -1);
  }

  // ---- drawing

  setTheme(theme: ReaderTheme): void {
    this.el.dataset.theme = theme;
    this.#update();
  }

  drawHighlights(): void {
    for (const page of this.#pages.values()) page.drawHighlights();
  }

  setLate(text: string): void {
    this.#late.textContent = text;
    this.#late.hidden = !text;
  }

  /** The document was opened again. */
  reload(): void {
    for (const page of this.#pages.values()) page.reload();
    this.#update();
  }

  /** Whether there is a page to see, or one that says why not. */
  get hasPage(): boolean {
    return [...this.#pages.values()].some((page) => !page.isEmpty);
  }

  /** A page with its text, to measure on. It isn't seen, and what is on screen stays where it is. */
  async measure<T>(number: number, look: (page: HTMLElement) => T): Promise<T> {
    const scale = 1.5;
    const page = new PdfPage(number, {
      ...this.#ctx,
      highlightsOn: () => [],
      hitOn: () => [],
      onSize: (_, size) => {
        const [width, height] = [size.width * scale, size.height * scale];
        page.place({ left: 0, top: 0, width, height }, scale);
        this.#learnInView(number, size);
      },
    });
    page.el.style.visibility = 'hidden';
    this.#inner.append(page.el);
    try {
      await page.addLayers();
      if (!page.el.querySelector('.text')) throw new Error(`No text for page ${number}`);
      return look(page.el);
    } finally {
      page.destroy();
    }
  }

  get isDrawing(): boolean {
    return this.#busy;
  }

  #update(): void {
    if (!this.#shown || this.#stop.signal.aborted) return;
    const { layout, el } = this;
    const { scrollTop, clientHeight } = el;
    const small = this.opts.small;
    const [first, last] = layout.between(
      scrollTop - clientHeight * (small ? 0.75 : 1),
      scrollTop + clientHeight * (small ? 2.25 : 2.5),
    );
    for (const [number, page] of this.#pages)
      if (number < first || number > last) {
        this.#pages.delete(number);
        page.destroy();
      }
    for (let number = first; number <= last; number++) {
      if (this.#pages.has(number)) continue;
      const page = new PdfPage(number, this.#ctx);
      page.place(layout.box(number), layout.scaleOf(number));
      this.#pages.set(number, page);
      // In the order of the book, for screen readers and for selecting across pages.
      const next = [...this.#pages.keys()].filter((n) => n > number).sort((a, b) => a - b)[0];
      this.#inner.insertBefore(page.el, next ? this.#pages.get(next)!.el : null);
    }
    // Something is on screen with nothing to see: whatever is being drawn for later can wait.
    const now = this.#drawing;
    if (now && this.#waits(now)) now.interrupt();
    void this.#pump();
  }

  #waits(drawing: PdfPage): boolean {
    const { scrollTop, clientHeight } = this.el;
    const [first, last] = this.layout.between(scrollTop, scrollTop + clientHeight);
    if (drawing.gone) return true;
    if (drawing.number >= first && drawing.number <= last) return false;
    return [...this.#pages.values()].some(
      (p) => p.number >= first && p.number <= last && p.isEmpty,
    );
  }

  /** The next thing to draw: what is on screen first, then what comes after it, then what was before. */
  #next(): { page: PdfPage; run: () => Promise<void> } | null {
    const { layout, el } = this;
    const { scrollTop, scrollLeft, clientHeight, clientWidth } = el;
    const [first, last] = layout.between(scrollTop, scrollTop + clientHeight);
    const pages = [...this.#pages.values()].sort((a, b) => a.number - b.number);
    const visible = pages.filter((p) => p.number >= first && p.number <= last);
    const others = [
      ...pages.filter((p) => p.number > last),
      ...pages.filter((p) => p.number < first).reverse(),
    ];
    for (const page of pages) page.dropDetail(visible.includes(page));
    const empty = visible.find((p) => p.isEmpty);
    if (empty) return { page: empty, run: () => empty.draw() };
    const stale = visible.find((p) => !p.isDrawn);
    if (stale) return { page: stale, run: () => stale.draw() };
    const bare = visible.find((p) => !p.hasLayers);
    if (bare) return { page: bare, run: () => bare.addLayers() };
    if (this.#speed < 1)
      for (const page of visible) {
        const box = layout.box(page.number);
        const x = Math.max(0, (scrollLeft - box.left) / box.width);
        const y = Math.max(0, (scrollTop - box.top) / box.height);
        const part = page.detailFor({
          x,
          y,
          width: Math.min(1, (scrollLeft + clientWidth - box.left) / box.width) - x,
          height: Math.min(1, (scrollTop + clientHeight - box.top) / box.height) - y,
        });
        if (part && part.width > 0 && part.height > 0)
          return { page: page, run: () => page.drawDetail(part) };
      }
    const waiting = others.find((p) => !p.isDrawn);
    if (waiting) return { page: waiting, run: () => waiting.draw() };
    const silent = others.find((p) => !p.hasLayers);
    if (silent) return { page: silent, run: () => silent.addLayers() };
    return null;
  }

  async #pump(): Promise<void> {
    if (this.#busy || this.#pinch) return;
    this.#busy = true;
    try {
      while (!this.#stop.signal.aborted && !document.hidden) {
        // Scrolling very fast, or still scrolling slowly over pages that are drawn: look again in a moment.
        const quiet = performance.now() - this.#lastScroll.at > 120;
        if (quiet) this.#speed = 0;
        if (this.#speed > 1) {
          clearTimeout(this.#retry);
          this.#retry = setTimeout(() => void this.#pump(), 130);
          if (this.#speed > FLING) return;
        }
        const job = this.#next();
        if (!job) break;
        this.#drawing = job.page;
        await job.run();
        this.#drawing = null;
        if (this.#pinch) return;
        this.opts.onBreak(false);
      }
    } finally {
      this.#busy = false;
      this.#drawing = null;
    }
    if (!this.#stop.signal.aborted) this.opts.onBreak(true);
  }

  // ---- fingers and the mouse

  #onClick(e: MouseEvent): void {
    const target = e.target as Element;
    if (target.closest('.link, .left-out')) {
      this.#lastTap = null;
      return;
    }
    if (isSelecting()) return;
    const box = this.el.getBoundingClientRect();
    const [x, y] = [e.clientX - box.left, e.clientY - box.top];
    const id = this.#hadSelection ? null : highlightAt(this.el, e.clientX, e.clientY);
    const tap = () =>
      id ? this.opts.onHighlight(id) : this.opts.onTap({ x: x / box.width, y: y / box.height });
    if (!this.#touch) {
      // (With a mouse a double click selects a word.)
      if (e.detail < 2) tap();
      return;
    }
    clearTimeout(this.#tapTimer);
    const last = this.#lastTap;
    const now = performance.now();
    if (last && now - last.at < DOUBLE_TAP_MS + 40 && Math.hypot(x - last.x, y - last.y) < 40) {
      this.#lastTap = null;
      const { zoom } = this.layout;
      const fitted = this.#comfortable ? this.layout.comfortableZoom() : 1;
      this.setZoom(zoom > fitted * 1.05 ? fitted : fitted * DOUBLE_TAP_ZOOM, x, y);
      return;
    }
    this.#lastTap = { at: now, x, y };
    this.#tapTimer = setTimeout(tap, DOUBLE_TAP_MS);
  }

  #onWheel(e: WheelEvent): void {
    // (Browsers also say a pinch on a touchpad this way.)
    if (!e.ctrlKey && !e.metaKey) {
      const now = performance.now();
      const by = Math.abs(e.deltaY) + Math.abs(e.deltaX);
      const { at, by: before, coasting } = this.#wheel;
      // What a touchpad sends after the fingers have left it has no pauses and only gets less.
      const fresh = !coasting || now - at > 150 || by > before * 1.5;
      if (fresh) this.#input();
      this.#wheel = { at: now, by, coasting: !fresh };
      return;
    }
    e.preventDefault();
    const box = this.el.getBoundingClientRect();
    const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 24 : 1;
    const by = Math.max(-60, Math.min(60, e.deltaY * lines));
    if (!this.#pinch) this.#startPinch(e.clientX - box.left, e.clientY - box.top, 0);
    this.#stretch(this.#pinch!.by * Math.exp(-by / 150));
    clearTimeout(this.#wheelEnd);
    this.#wheelEnd = setTimeout(() => this.#endPinch(), 180);
  }

  #wheelEnd: ReturnType<typeof setTimeout> | undefined;
  /** While the pages are only stretched, which is quick. They are laid out and drawn afterwards. */
  #pinch: {
    from: number;
    by: number;
    /** The point of the pages between the fingers (or under the mouse), and where it is to be in the view. */
    point: { left: number; top: number };
    x: number;
    y: number;
    /** Of the fingers when they came down. 0 with a mouse. */
    distance: number;
  } | null = null;

  #startPinch(x: number, y: number, distance: number): void {
    const point = { left: this.el.scrollLeft + x, top: this.el.scrollTop + y };
    this.#pinch = { from: this.layout.zoom, by: 1, point, x, y, distance };
    this.#inner.style.willChange = 'transform';
  }

  #stretch(by: number): void {
    const pinch = this.#pinch!;
    pinch.by = this.#limit(pinch.from * by) / pinch.from;
    const { point } = pinch;
    // (The view may still scroll by itself, when one finger was already moving it.)
    const left = this.el.scrollLeft + pinch.x;
    const top = this.el.scrollTop + pinch.y;
    this.#inner.style.transform = `translate(${left}px, ${top}px) scale(${pinch.by}) translate(${-point.left}px, ${-point.top}px)`;
  }

  #endPinch(): void {
    const pinch = this.#pinch;
    if (!pinch) return;
    clearTimeout(this.#wheelEnd);
    this.#pinch = null;
    this.#inner.style.transform = '';
    this.#inner.style.willChange = '';
    this.#zoomAt(pinch.from * pinch.by, pinch.point, pinch.x, pinch.y);
  }

  #fingers(e: TouchEvent): [x: number, y: number, distance: number] {
    const [a, b] = [e.touches[0]!, e.touches[1]!];
    const box = this.el.getBoundingClientRect();
    return [
      (a.clientX + b.clientX) / 2 - box.left,
      (a.clientY + b.clientY) / 2 - box.top,
      Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    ];
  }

  #onTouchStart(e: TouchEvent): void {
    if (e.touches.length !== 2) return;
    if (e.cancelable) e.preventDefault();
    clearTimeout(this.#tapTimer);
    this.#lastTap = null;
    this.#endPinch();
    this.#startPinch(...this.#fingers(e));
  }

  #onTouchMove(e: TouchEvent): void {
    if (e.touches.length === 1) this.#input();
    if (!this.#pinch?.distance || e.touches.length < 2) return;
    if (e.cancelable) e.preventDefault();
    const [x, y, distance] = this.#fingers(e);
    this.#pinch.x = x;
    this.#pinch.y = y;
    this.#stretch(distance / this.#pinch.distance);
  }

  destroy(): void {
    this.#stop.abort();
    this.#resize.disconnect();
    clearTimeout(this.#tapTimer);
    clearTimeout(this.#wheelEnd);
    clearTimeout(this.#retry);
    cancelAnimationFrame(this.#frame);
    for (const page of this.#pages.values()) page.destroy();
    this.#pages.clear();
    this.el.remove();
    this.#late.remove();
  }
}
