/**
 * Books with a fixed layout (picture books, comics, some textbooks): each spine item is one page of a set
 * size, shown whole, alone or two side by side. foliate-js has a renderer of its own for them, with fewer
 * methods than the paginator the rest of the reader was written for. `adaptFixed` gives it the ones that
 * are missing, so that everything else can treat it as a paginator that always shows its only screen.
 */
import { Overlayer } from '../vendor/foliate-js/overlayer.js';
import type {
  FoliateBook,
  FoliateContent,
  FoliateOverlayer,
  FoliatePaginator,
} from '../vendor/foliate-js/view.js';

interface Size {
  width: number;
  height: number;
}

/** Pages on either side of the ones on screen that are kept ready, so that turning is quick. */
const NEARBY = 2;

export const isFixed = (book: FoliateBook) => book.rendition?.layout === 'pre-paginated';

const sizeOf = (width: unknown, height: unknown): Size | null => {
  const w = parseFloat(String(width));
  const h = parseFloat(String(height));
  return w > 0 && h > 0 && w < Infinity && h < Infinity ? { width: w, height: h } : null;
};

const parseViewport = (s: string | null | undefined): Size | null => {
  const value = (name: string) =>
    new RegExp(`(?:^|[\\s,;])${name}\\s*=\\s*([\\d.]+)`).exec(s ?? '');
  return sizeOf(value('width')?.[1], value('height')?.[1]);
};

const isSvg = (doc: Document) => doc.documentElement.localName === 'svg';
const viewportMeta = (doc: Document) => doc.querySelector('meta[name="viewport"]');

/** The size a page says it has. */
const statedSize = (doc: Document): Size | null => {
  if (!isSvg(doc)) return parseViewport(viewportMeta(doc)?.getAttribute('content'));
  const svg = doc.documentElement;
  const box =
    svg
      .getAttribute('viewBox')
      ?.trim()
      .split(/[\s,]+/) ?? [];
  return sizeOf(box[2], box[3]) ?? sizeOf(svg.getAttribute('width'), svg.getAttribute('height'));
};

const bookSize = (book: FoliateBook): Size | null => {
  const v = book.rendition?.viewport;
  return typeof v === 'object' ? sizeOf(v.width, v.height) : parseViewport(v);
};

/** Writes the size where foliate-js looks for it: it doesn't cope with a missing or an odd one. */
const stateSize = (doc: Document, { width, height }: Size) => {
  if (isSvg(doc)) {
    const svg = doc.documentElement;
    if (!/^\S+\s\S+\s\S+\s\S+$/.test(svg.getAttribute('viewBox') ?? ''))
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    return;
  }
  let meta = viewportMeta(doc);
  if (!meta) {
    meta = doc.createElement('meta');
    meta.setAttribute('name', 'viewport');
    (doc.head ?? doc.documentElement).append(meta);
  }
  meta.setAttribute('content', `width=${width},height=${height}`);
};

/**
 * Before foliate-js opens the book: when to show two pages side by side. Only ever on a screen wider than
 * it is tall, whatever the book says ("both" would make two tiny pages on a phone).
 */
export async function prepareFixed(book: FoliateBook) {
  const rendition = (book.rendition ??= {});
  if (rendition.spread === 'none') return;
  const asks =
    /^(landscape|portrait|both)$/.test(rendition.spread ?? '') ||
    book.sections.some((s) => s.pageSpread === 'left' || s.pageSpread === 'right');
  let wide = false;
  if (!asks) {
    // The book leaves it to us. Pages that are wider than tall fill the screen better one by one.
    const inner = book.sections[Math.floor(book.sections.length / 2)];
    const doc = await inner?.createDocument?.().catch(() => null);
    const size = (doc && statedSize(doc)) ?? bookSize(book);
    wide = !!size && size.width > size.height;
  }
  rendition.spread = wide ? 'none' : 'landscape';
}

export interface FixedPages {
  /** The page the reader is at: the one asked for, else the first one on screen. */
  page(): number;
  /** The pages on screen. */
  shown(): number[];
  /** How far through the book the last page on screen is, 0..1, by pages. */
  fraction(): number;
  /** The page at a fraction of the book (the inverse of `fraction`). */
  pageAt(fraction: number): number;
  close(): void;
}

/** After foliate-js opened the book, before the first page is shown. */
export function adaptFixed(r: FoliatePaginator, book: FoliateBook): FixedPages {
  const { sections } = book;
  const known = new WeakMap<Document, { index: number; overlayer: FoliateOverlayer }>();
  let lastSize: Size | null = null;

  // ---- loading: one page at a time (foliate-js counts who uses a shared stylesheet, and two pages
  // loaded at once would lose it), the pages nearby ahead of time, and those far away let go -------------
  const held = new Map<number, Promise<string>>();
  let loading: Promise<unknown> = Promise.resolve();
  let round = 0;
  const originals = sections.map((s) => ({
    load: s.load.bind(s),
    unload: s.unload?.bind(s),
  }));
  const hold = (i: number): Promise<string> => {
    let url = held.get(i);
    if (!url) {
      url = loading.then(() => originals[i]!.load());
      loading = url.catch(() => held.delete(i));
      held.set(i, url);
    }
    return url;
  };
  const release = (i: number) => {
    const url = held.get(i);
    held.delete(i);
    url?.then(() => originals[i]!.unload?.()).catch(() => {});
  };
  for (const [i, s] of sections.entries())
    s.load = () => {
      round++; // what is wanted now goes before what may be wanted next
      return hold(i);
    };
  const keepNearby = async (pages: number[]) => {
    if (!pages.length) return;
    const mine = ++round;
    const first = Math.max(0, pages[0]! - NEARBY);
    const last = Math.min(sections.length - 1, pages.at(-1)! + NEARBY);
    for (const i of held.keys()) if (i < first || i > last) release(i);
    for (let i = last; i >= first; i--) {
      await hold(i).catch(() => {});
      if (round !== mine) return;
    }
  };

  // ---- pages on screen -----------------------------------------------------------------------------
  r.addEventListener('load', (e) => {
    const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail;
    const img = doc.querySelector('img');
    const size = statedSize(doc) ??
      bookSize(book) ??
      sizeOf(img?.naturalWidth, img?.naturalHeight) ??
      lastSize ?? { width: 1000, height: 1400 };
    lastSize = size;
    stateSize(doc, size);
    const overlayer = new Overlayer();
    known.set(doc, { index, overlayer });
    const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
    if (!frame?.parentElement) return;
    // Paper is white whatever the theme: a page that doesn't say so counts on it.
    Object.assign(frame.style, { background: '#fff', colorScheme: 'light' });
    // The marks are drawn in the page's own measure and scale with it.
    overlayer.element.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
    frame.parentElement.style.position = 'relative';
    frame.parentElement.append(overlayer.element);
  });

  const original = {
    getContents: r.getContents.bind(r),
    goTo: r.goTo.bind(r),
    next: r.next.bind(r),
    prev: r.prev.bind(r),
  };
  const isShown = (doc: Document) =>
    (doc.defaultView?.frameElement as HTMLElement | null)?.parentElement?.style.display !== 'none';
  const contents = () =>
    original
      .getContents()
      .flatMap(({ doc }): FoliateContent[] => {
        const k = doc && known.get(doc);
        return k ? [{ doc, ...k }] : []; // the empty half of a spread is not a page
      })
      .sort((a, b) => a.index - b.index);
  const shown = () => contents().filter((c) => isShown(c.doc));

  let asked: number | null = null;
  const page = () => {
    const pages = shown().map((c) => c.index);
    if (asked != null && pages.includes(asked)) return asked;
    // Nothing on screen when the page's file is missing: it is still where the reader is.
    return pages[0] ?? asked ?? Math.max(0, (r as unknown as { index: number }).index);
  };

  let reported = false;
  r.addEventListener('relocate', () => {
    reported = true;
    void keepNearby(shown().map((c) => c.index));
  });
  // One move at a time: a second one would clear the pages the first is still putting up.
  let moves: Promise<unknown> = Promise.resolve();
  const move = (fn: () => Promise<void>): Promise<void> => {
    const done = moves.then(fn);
    moves = done.catch(() => {});
    return done;
  };

  const turn = (dir: 'next' | 'prev') => () =>
    move(async () => {
      asked = null;
      await original[dir]();
      // Going back puts foliate-js at the last page of a spread; stay with the first if the screen
      // is turned and only has room for one.
      const pages = shown();
      if (pages.length > 1) await original.goTo({ index: pages[0]!.index });
    });
  const methods = {
    getContents: () => {
      const at = page();
      const rank = (c: FoliateContent) => (c.index === at ? 0 : isShown(c.doc) ? 1 : 2);
      return contents().sort((a, b) => rank(a) - rank(b));
    },
    goTo: (target: { index: number }) =>
      move(async () => {
        const { index } = target;
        if (!sections[index]) throw new Error(`No page ${index}`);
        asked = index;
        reported = false;
        await original.goTo({ index });
        // foliate-js says nothing when the page was in the spread on screen already.
        if (!reported)
          r.dispatchEvent(
            new CustomEvent('relocate', {
              detail: { reason: 'navigation', range: null, index, fraction: 0, size: 1 },
            }),
          );
      }),
    next: turn('next'),
    prev: turn('prev'),
    nextSection: turn('next'),
    prevSection: turn('prev'),
    scrollToAnchor: async () => {},
    setStyles: () => {},
  };
  for (const [name, value] of Object.entries(methods)) Object.defineProperty(r, name, { value });
  // Where the paginator is when it shows the first of its pages (there is an empty one before it), in the
  // pages' own measure, which is what the read-along compares with.
  const width = (): number => lastSize?.width ?? 1;
  for (const [name, get] of Object.entries({
    size: width,
    start: width,
    end: () => width() * 2,
    viewSize: () => width() * 3,
    scrolled: (): boolean => false,
  }))
    Object.defineProperty(r, name, { get });

  return {
    page,
    shown: () => shown().map((c) => c.index),
    fraction: () => ((shown().at(-1)?.index ?? page()) + 1) / (sections.length || 1),
    pageAt: (fraction) =>
      Math.max(0, Math.min(sections.length - 1, Math.ceil(fraction * sections.length - 1e-6) - 1)),
    close() {
      round++;
      for (const i of held.keys()) release(i);
    },
  };
}
