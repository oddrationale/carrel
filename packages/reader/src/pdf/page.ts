import type { PDFDocumentProxy, PDFPageProxy, RenderTask, TextLayer } from 'pdfjs-dist';
import type { HighlightArea, ReaderTheme } from '../types.js';
import { LEFT_OUT } from './assets.js';
import { freeCanvas, isKeptScan, recolour } from './colours.js';
import type { Pdfjs } from './document.js';
import { type PdfHighlight, drawOnPage } from './highlights.js';
import type { Box, Size } from './layout.js';
import type { PdfPictures } from './types.js';

export type Dest = string | unknown[];

export interface PageContext {
  pdfjs: Pdfjs;
  /** The document may be opened again under the pages, and it can take a moment until it is there. */
  doc(): Promise<PDFDocumentProxy>;
  look(): { theme: ReaderTheme; pictures: PdfPictures };
  highlightsOn(page: number): PdfHighlight[];
  /** Where the search hit is on this page. */
  hitOn(page: number): HighlightArea[];
  /** Pixels for one of CSS, at most, however fine the screen is. */
  maxDensity: number;
  /** Pixels a drawing of a whole page may have, and one of the part that is on screen when zoomed in. */
  maxPixels: number;
  maxDetailPixels: number;
  /** Let go of a page's decoded pictures as soon as it is drawn. */
  thrifty: boolean;
  onSize(page: number, size: Size): void;
  onDest(dest: Dest): void;
  onAction(name: string): void;
  onDownload?: (() => void) | undefined;
}

interface Part {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Browsers show nothing on a canvas with a longer side. */
const LONGEST_SIDE = 16_384;

/** How much of its scale a drawing can keep, to have no more pixels than this. */
const fitting = (width: number, height: number, maxPixels: number): number =>
  Math.min(1, Math.sqrt(maxPixels / (width * height)), LONGEST_SIDE / Math.max(width, height));

type TextItem = { str: string; transform: number[]; width: number; height: number };

class Interrupted extends Error {}

const isCancelled = (error: unknown) =>
  error instanceof Interrupted ||
  (error instanceof Error && error.name === 'RenderingCancelledException');

/** Only addresses that open a page or a new mail, whatever the PDF says. */
const safeUrl = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    return /^(https?|mailto):$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

/** One page on screen, or near it. */
export class PdfPage {
  readonly el = document.createElement('div');
  failed = false;
  #proxy: Promise<PDFPageProxy> | null = null;
  #loaded: PDFPageProxy | null = null;
  #canvas: HTMLCanvasElement | null = null;
  #detail: HTMLCanvasElement | null = null;
  #task: RenderTask | null = null;
  #text: TextLayer | null = null;
  #note = document.createElement('div');
  #leftOut: HTMLElement | null = null;
  #highlights: SVGSVGElement | null = null;
  #box: Box = { left: 0, top: 0, width: 0, height: 0 };
  #scale = 1;
  /** The page's own size in points, once it is known. An odd page is shown shorter than it says it is. */
  #size: Size | null = null;
  /** Where the pictures are, once the page was drawn. */
  #pictures: Float32Array | null = null;
  /** What the canvas shows: its scale and colours. */
  #drawn = '';
  #drawnScale = 0;
  #detailDrawn = '';
  #detailPart: Part | null = null;
  #layers: 'none' | 'loading' | 'done' = 'none';
  #gone = false;
  #interrupt: (reason: unknown) => void = () => {};

  constructor(
    readonly number: number,
    private readonly ctx: PageContext,
  ) {
    this.el.className = 'page';
    this.el.dataset.page = String(number);
    this.el.setAttribute('role', 'group');
    this.el.setAttribute('aria-label', `Page ${number}`);
    this.#note.className = 'note';
    this.#note.setAttribute('aria-hidden', 'true');
    this.#note.textContent = String(number);
    this.el.append(this.#note);
  }

  get gone(): boolean {
    return this.#gone;
  }

  place(box: Box, scale: number): void {
    this.#box = box;
    this.#scale = scale;
    const { style } = this.el;
    style.left = `${box.left}px`;
    style.top = `${box.top}px`;
    style.width = `${box.width}px`;
    style.height = `${box.height}px`;
    style.setProperty('--total-scale-factor', String(scale));
    this.#placeDetail();
    this.drawHighlights();
  }

  /** Over the drawing and under the text. Again for another size, and once the page has its colours. */
  drawHighlights(): void {
    this.#highlights?.remove();
    this.#highlights = null;
    const list = this.ctx.highlightsOn(this.number);
    const hit = this.ctx.hitOn(this.number);
    if (!list.length && !hit.length) return;
    const { theme, pictures } = this.ctx.look();
    const light = theme === 'dark' && isKeptScan(pictures, this.#pictures);
    this.#highlights = drawOnPage(list, hit, this.#box, light ? 'light' : theme);
    this.el.append(this.#highlights);
  }

  async #load(): Promise<PDFPageProxy> {
    if (!this.#proxy) {
      const proxy = this.ctx.doc().then((doc) => doc.getPage(this.number));
      this.#proxy = proxy;
      proxy.then(
        (page) => {
          if (this.#proxy === proxy) this.#loaded = page;
        },
        () => {},
      );
    }
    const page = await this.#unlessInterrupted(this.#proxy);
    const { width, height } = page.getViewport({ scale: 1 });
    if (width > 0 && height > 0) {
      this.#size = { width, height };
      this.ctx.onSize(this.number, { width, height });
    }
    return page;
  }

  /** A part of the file can be long in coming. By then something else may be more important. */
  #unlessInterrupted<T>(work: Promise<T>): Promise<T> {
    return new Promise((done, fail) => {
      this.#interrupt = fail;
      if (this.#gone) fail(new Interrupted());
      work.then(done, fail);
    });
  }

  /** Stops what is being drawn. It can be asked for again. */
  interrupt(): void {
    this.#task?.cancel();
    this.#interrupt(new Interrupted());
  }

  /** The document was opened again: ask the new one from now on. What is drawn stays. */
  reload(): void {
    this.interrupt();
    if (!this.#detail) this.#detailPart = null;
    this.#proxy = null;
    this.#loaded = null;
  }

  #look(): string {
    const { theme, pictures } = this.ctx.look();
    return theme === 'dark' ? `dark ${pictures}` : theme;
  }

  /** What a drawing measures goes by the page itself, not by the room it is shown in. */
  #points(): Size {
    const { width, height } = this.#box;
    return this.#size ?? { width: width / this.#scale, height: height / this.#scale };
  }

  /** Pixels for one point, as many as the screen shows and the memory allows. */
  #density(): { wanted: number; main: number } {
    const wanted = this.#scale * Math.min(this.ctx.maxDensity, devicePixelRatio || 1);
    const { width, height } = this.#points();
    return {
      wanted,
      main: wanted * fitting(width * wanted, height * wanted, this.ctx.maxPixels),
    };
  }

  /** Whether the page looks right as a whole. */
  get isDrawn(): boolean {
    if (this.failed) return true;
    if (this.#drawn !== this.#look() || !this.#canvas) return false;
    const { main } = this.#density();
    // (Much too fine isn't right either: it is memory nobody sees.)
    return Math.abs(this.#drawnScale / main - 1) < 0.02;
  }

  get isEmpty(): boolean {
    return !this.#canvas && !this.failed;
  }

  get hasLayers(): boolean {
    return this.#layers !== 'none' || this.failed;
  }

  async draw(): Promise<void> {
    const look = this.#look();
    const { theme, pictures } = this.ctx.look();
    try {
      const page = await this.#load();
      const { main } = this.#density();
      const { canvas } = await this.#render(page, main, null);
      if (this.#gone) return freeCanvas(canvas);
      this.#pictures = page.imageCoordinates as Float32Array | null;
      const shown = recolour(canvas, theme, pictures, this.#pictures);
      shown.style.cssText = 'left:0;top:0;width:100%;height:100%';
      const old = this.#canvas;
      this.#canvas = shown;
      this.#drawn = look;
      this.#drawnScale = main;
      if (old) old.replaceWith(shown);
      else this.#note.after(shown);
      freeCanvas(old);
      this.#note.hidden = true;
      this.#note.style.display = 'none';
      this.drawHighlights();
      if (page.objs.has(LEFT_OUT)) this.#sayLeftOut();
      if (this.ctx.thrifty) page.cleanup();
    } catch (error) {
      if (this.#gone || isCancelled(error)) return;
      this.#fail(error);
    }
  }

  #fail(error: unknown): void {
    console.warn(`[reader] page ${this.number} can't be shown`, error);
    this.failed = true;
    if (this.#canvas) return;
    this.#note.textContent = `Can’t show page ${this.number}.`;
    this.#note.removeAttribute('aria-hidden');
  }

  /** A picture on this page takes more memory than this device may have for it. */
  #sayLeftOut(): void {
    if (this.#leftOut) return;
    const box = (this.#leftOut = document.createElement('div'));
    box.className = 'left-out';
    const words = document.createElement('p');
    words.textContent = 'This picture is too large to show.';
    box.append(words);
    const { onDownload } = this.ctx;
    if (onDownload) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Download the book';
      button.addEventListener('click', () => onDownload());
      words.append(' ', button);
    }
    this.el.append(box);
  }

  async #render(
    page: PDFPageProxy,
    scale: number,
    part: Part | null,
  ): Promise<{ canvas: HTMLCanvasElement }> {
    const viewport = page.getViewport({ scale });
    const width = Math.max(1, Math.round((part?.width ?? 1) * viewport.width));
    const height = Math.max(1, Math.round((part?.height ?? 1) * viewport.height));
    // (The scale was chosen for this. It is checked where it matters: what a file says can be anything.)
    const { maxPixels, maxDetailPixels } = this.ctx;
    if (!(fitting(width, height, part ? maxDetailPixels : maxPixels) > 0.98))
      throw new Error(`${width} by ${height} is too large to draw`);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const { AnnotationMode } = this.ctx.pdfjs;
    this.#task = page.render({
      canvas,
      viewport,
      annotationMode: AnnotationMode.ENABLE,
      recordImages: !part && this.ctx.look().theme === 'dark',
      ...(part
        ? { transform: [1, 0, 0, 1, -part.x * viewport.width, -part.y * viewport.height] }
        : {}),
    });
    try {
      await this.#task.promise;
      return { canvas };
    } catch (error) {
      freeCanvas(canvas);
      throw error;
    } finally {
      this.#task = null;
    }
  }

  /** The part of the page on screen (0..1), when it needs to be drawn finer than the whole page is. */
  detailFor(view: Part): Part | null {
    const { wanted, main } = this.#density();
    if (this.failed || !this.#canvas || wanted < main * 1.1) return null;
    const drawn = `${this.#look()} ${wanted.toFixed(3)}`;
    const have = this.#detailPart;
    const inside =
      have &&
      this.#detailDrawn === drawn &&
      view.x >= have.x - 1e-3 &&
      view.y >= have.y - 1e-3 &&
      view.x + view.width <= have.x + have.width + 1e-3 &&
      view.y + view.height <= have.y + have.height + 1e-3;
    if (inside) return null;
    // A little more than the screen, so that a small move doesn't need another one. But rather sharp than more.
    const { width, height } = this.#points();
    const pixels = view.width * width * wanted * view.height * height * wanted;
    const spare = (Math.sqrt(this.ctx.maxDetailPixels / pixels) - 1) / 2;
    const more = Math.min(0.2, Math.max(0.03, spare));
    const x = Math.max(0, view.x - view.width * more);
    const y = Math.max(0, view.y - view.height * more);
    return {
      x,
      y,
      width: Math.min(1, view.x + view.width * (1 + more)) - x,
      height: Math.min(1, view.y + view.height * (1 + more)) - y,
    };
  }

  /** When the zoom no longer calls for it, or the page is no longer on screen. */
  dropDetail(visible: boolean): void {
    const { wanted, main } = this.#density();
    if (!this.#detailPart || (visible && wanted >= main * 1.1)) return;
    freeCanvas(this.#detail);
    this.#detail = null;
    this.#detailPart = null;
    this.#loaded?.cleanup();
  }

  async drawDetail(part: Part): Promise<void> {
    const look = this.#look();
    const { theme, pictures } = this.ctx.look();
    const { wanted } = this.#density();
    try {
      const page = await this.#load();
      const { width, height } = this.#points();
      const scale =
        wanted *
        fitting(
          part.width * width * wanted,
          part.height * height * wanted,
          this.ctx.maxDetailPixels,
        );
      const { canvas } = await this.#render(page, scale, part);
      if (this.#gone) return freeCanvas(canvas);
      const shown = recolour(canvas, theme, pictures, this.#pictures, part);
      freeCanvas(this.#detail);
      this.#detail = shown;
      this.#detailPart = part;
      this.#detailDrawn = `${look} ${wanted.toFixed(3)}`;
      this.#placeDetail();
      this.#canvas?.after(shown);
    } catch (error) {
      if (this.#gone || isCancelled(error)) return;
      console.warn('[reader] detail', error);
      // The page as a whole is still there. Try again elsewhere on it, not here over and over.
      freeCanvas(this.#detail);
      this.#detail = null;
      this.#detailPart = part;
      this.#detailDrawn = `${look} ${wanted.toFixed(3)}`;
    }
  }

  #placeDetail(): void {
    if (!this.#detail || !this.#detailPart) return;
    const { x, y, width, height } = this.#detailPart;
    this.#detail.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${width * 100}%;height:${height * 100}%`;
  }

  /** The text to select and to read aloud, and the links. */
  async addLayers(): Promise<void> {
    if (this.#layers !== 'none') return;
    this.#layers = 'loading';
    try {
      const page = await this.#load();
      const [content, annotations] = await this.#unlessInterrupted(
        Promise.all([
          page.getTextContent({ includeMarkedContent: false }),
          page.getAnnotations({ intent: 'display' }) as Promise<Record<string, unknown>[]>,
        ]),
      );
      if (this.#gone) return;
      const viewport = page.getViewport({ scale: 1 });
      const items = content.items.filter((item) => 'str' in item) as unknown as TextItem[];
      if (items.length) {
        const container = document.createElement('div');
        container.className = 'text';
        const { rawDims } = viewport as unknown as {
          rawDims: { pageWidth: number; pageHeight: number };
        };
        this.#text = new this.ctx.pdfjs.TextLayer({
          textContentSource: content,
          container,
          viewport,
        });
        await this.#text.render();
        if (this.#gone) return;
        // (PDF.js rounds these in CSS, which older browsers don't know.)
        container.style.width = `calc(var(--total-scale-factor) * ${rawDims.pageWidth}px)`;
        container.style.height = `calc(var(--total-scale-factor) * ${rawDims.pageHeight}px)`;
        const end = document.createElement('div');
        end.className = 'end';
        container.append(end);
        container.addEventListener('pointerdown', () => container.classList.add('selecting'));
        this.el.append(container);
      }
      for (const link of annotations) {
        if (link.subtype !== 'Link' || !Array.isArray(link.rect)) continue;
        const el = this.#link(link, items);
        if (!el) continue;
        const [a, b, c, d] = link.rect as [number, number, number, number];
        const [x1, y1] = viewport.convertToViewportPoint(a, b) as [number, number];
        const [x2, y2] = viewport.convertToViewportPoint(c, d) as [number, number];
        const { width, height } = viewport;
        el.style.left = `${(Math.min(x1, x2) / width) * 100}%`;
        el.style.top = `${(Math.min(y1, y2) / height) * 100}%`;
        el.style.width = `${(Math.abs(x2 - x1) / width) * 100}%`;
        el.style.height = `${(Math.abs(y2 - y1) / height) * 100}%`;
        this.el.append(el);
      }
      this.#layers = 'done';
    } catch (error) {
      if (this.#gone) return;
      // Without it the page can still be read.
      if (!isCancelled(error)) console.warn(`[reader] no text for page ${this.number}`, error);
      this.#layers = isCancelled(error) ? 'none' : 'done';
    }
  }

  #link(link: Record<string, unknown>, items: TextItem[]): HTMLElement | null {
    const text = textIn(link.rect as number[], items);
    const url = safeUrl(link.url);
    if (url) {
      const a = document.createElement('a');
      a.className = 'link';
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = url;
      a.setAttribute('aria-label', text || url);
      return a;
    }
    const { dest, action } = link;
    let go: (() => void) | null = null;
    if (typeof dest === 'string' || Array.isArray(dest)) go = () => this.ctx.onDest(dest);
    else if (typeof action === 'string') go = () => this.ctx.onAction(action);
    if (!go) return null;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'link';
    button.setAttribute('aria-label', text || 'Link');
    button.addEventListener('click', go);
    return button;
  }

  destroy(): void {
    this.#gone = true;
    this.interrupt();
    this.#text?.cancel();
    freeCanvas(this.#canvas);
    freeCanvas(this.#detail);
    this.#canvas = this.#detail = null;
    this.el.remove();
    const page = this.#loaded;
    // (After a render that was just stopped has let go of it.)
    if (page) setTimeout(() => page.cleanup(), 0);
  }
}

/** The words under a link, to name it. */
function textIn([a = 0, b = 0, c = 0, d = 0]: number[], items: TextItem[]): string {
  const [left, right] = [Math.min(a, c), Math.max(a, c)];
  const [bottom, top] = [Math.min(b, d), Math.max(b, d)];
  const words: string[] = [];
  for (const { str, transform, width, height } of items) {
    const x = transform[4]!;
    const middle = transform[5]! + height * 0.35;
    if (!str || !(width > 0) || middle < bottom || middle > top) continue;
    if (x + width <= left || x >= right) continue;
    // Often the item is the whole line and the link a few words of it.
    let from = Math.round((Math.max(0, left - x) / width) * str.length);
    let to = Math.round((Math.min(width, right - x) / width) * str.length);
    while (from > 0 && from < str.length && /\S/.test(str[from - 1]!) && /\S/.test(str[from]!))
      from--;
    while (to > 0 && to < str.length && /\S/.test(str[to - 1]!) && /\S/.test(str[to]!)) to++;
    words.push(str.slice(from, to));
  }
  return words.join(' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}
