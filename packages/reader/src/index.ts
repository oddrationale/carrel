import { makeBook } from '../vendor/foliate-js/view.js';
import type {
  FoliateBook,
  FoliateRelocateDetail,
  FoliateResolved,
  FoliateTocItem,
  FoliateView,
} from '../vendor/foliate-js/view.js';
import { collapse, compare } from '../vendor/foliate-js/epubcfi.js';
import { searchMatcher } from '../vendor/foliate-js/search.js';
import { textWalker } from '../vendor/foliate-js/text-walker.js';
import { cleanBook } from './clean.js';
import { type FixedPages, adaptFixed, isFixed, prepareFixed } from './fixed.js';
import {
  createHighlights,
  passageIn,
  selectedText,
  textOfSection,
  textRangesIn,
} from './highlights.js';
import { prettyLabel } from './labels.js';
import {
  drawHit,
  drawPlace,
  lineBoxes,
  linesInView,
  sentenceRangeAt,
  textLeftOf,
} from './marks.js';
import { paragraphRange, paragraphsOf, positionOf } from './paragraphs.js';
import { findPassages } from './passages.js';
import { createReadAlong } from './read-along.js';
import {
  DEFAULT_FONT_SIZE,
  PAGE_MARGIN,
  SIDE_PADDING,
  bookCss,
  fadeMask,
  lineHeightFor,
  maxInlineSizeFor,
  palettes,
} from './theme.js';
import type {
  GoToOptions,
  ReadAlongHandle,
  ReaderBookmark,
  ReaderFlow,
  ReaderHandle,
  ReaderLocator,
  ReaderOptions,
  ReaderTheme,
  ReaderTocItem,
  RelocateEvent,
  SearchHit,
  SelectionEvent,
} from './types.js';

export type * from './types.js';
export { prettyLabel } from './labels.js';
export { palettes } from './theme.js';

const WORDS_PER_MINUTE = 250;
const PLACE_KEY = 'carrel-place';
const HIT_KEY = 'carrel-hit';
/** Fixed layout: a finger that moves this far sideways turns the page. */
const SWIPE = 40;
const CFI_RE = /^epubcfi\(.*\)$/;

interface Mark {
  index: number;
  range: Range;
}

const clampFont = (px: number) => Math.min(32, Math.max(12, Math.round(px)));

const formatTitle = (t: unknown): string => {
  if (!t) return '';
  if (typeof t === 'string') return t;
  if (typeof t === 'object') {
    const v = Object.values(t as Record<string, unknown>)[0];
    return typeof v === 'string' ? v : '';
  }
  return '';
};

const countWords = (s: string) => {
  const m = s.match(/[\p{L}\p{N}’']+/gu);
  return m ? m.length : 0;
};

/** Clean a phrase from the server (may contain `<mark>`, entities, ellipses). */
const cleanPhrase = (s: string) => {
  let t = s.replace(/<[^>]*>/g, '');
  if (typeof DOMParser !== 'undefined' && /&[#a-z0-9]+;/i.test(t)) {
    t = new DOMParser().parseFromString(`<p>${t}</p>`, 'text/html').body.textContent ?? t;
  }
  return t
    .replace(/\s+/g, ' ')
    .replace(/^[\s.…]+|[\s.…]+$/g, '')
    .trim();
};

/** Phrases to try, longest first, so an approximate snippet still lands somewhere sensible. */
const phraseCandidates = (phrase: string): string[] => {
  const p = cleanPhrase(phrase);
  if (!p) return [];
  const out = [p];
  const words = p.split(' ');
  if (words.length > 8) out.push(words.slice(0, 8).join(' '));
  if (words.length > 5) out.push(words.slice(0, 5).join(' '));
  // Longest run of words without punctuation (quotes and dashes differ between sources).
  const runs = p
    .split(/[^\p{L}\p{N}\s']+/u)
    .map((r) => r.trim())
    .filter((r) => r.split(' ').length >= 3);
  runs.sort((a, b) => b.length - a.length);
  if (runs[0]) out.push(runs[0]);
  return [...new Set(out)];
};

/**
 * Open an EPUB in `container` (scrolled or paginated, Carrel typography).
 * Returns a handle immediately; `handle.ready` resolves when the first place is shown.
 */
export function createReader(container: HTMLElement, opts: ReaderOptions): ReaderHandle {
  let theme: ReaderTheme = opts.theme ?? 'light';
  let fontSize = clampFont(opts.fontSize ?? DEFAULT_FONT_SIZE);
  let flow: ReaderFlow = opts.flow === 'paginated' ? 'paginated' : 'scrolled';
  /** Set for a book with a fixed layout, which is always shown page by page. */
  let fixed: FixedPages | null = null;
  const paged = () => !!fixed || flow === 'paginated';
  let destroyed = false;
  let book: FoliateBook | null = null;
  let location: RelocateEvent | null = null;
  let toc: ReaderTocItem[] = [];
  let place: Mark | null = null;
  /** After opening at a CFI, report exactly that CFI until the reader moves (no drift). */
  let pinnedCfi: string | null = null;
  /** Scroll offset of the last relocate, to tell a reader's scroll from re-anchoring. */
  let lastStart = 0;
  let hit: Mark | null = null;
  /** When the reader last scrolled or turned a page themselves (read-along holds off after it). */
  let lastUserMove = -Infinity;
  /** Read-along is moving the page until this time; scrolls before it aren't the reader's. */
  let autoMoveUntil = -Infinity;
  /** More than 0 while the book opens, or goes to a search hit to look at. Where that leads isn't reading. */
  let showing = 0;
  const show = async <T>(move: () => Promise<T>): Promise<T> => {
    showing++;
    try {
      return await move();
    } finally {
      showing--;
    }
  };
  const userMoved = () => {
    lastUserMove = performance.now();
  };
  /** TOC fragments per section index, in book order (for "minutes left in chapter"). */
  const tocFragments = new Map<number, string[]>();
  const tocLabelBySection = new Map<number, string>();
  const cleanups: (() => void)[] = [];
  const listen = <T extends EventTarget>(
    target: T,
    type: string,
    fn: (e: never) => void,
    options?: AddEventListenerOptions,
  ) => {
    target.addEventListener(type, fn as EventListener, options);
    cleanups.push(() => target.removeEventListener(type, fn as EventListener, options));
  };

  // The wrapper carries the theme background, so the fades (a mask on the view) always fade
  // into the page colour, whatever the embedding app puts behind the container.
  const wrapper = document.createElement('div');
  wrapper.className = 'carrel-reader';
  Object.assign(wrapper.style, {
    position: 'relative',
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    background: palettes[theme].bg,
  });
  const host = document.createElement('foliate-view') as FoliateView;
  Object.assign(host.style, { display: 'block', width: '100%', height: '100%' });
  wrapper.append(host);
  const setFade = (scrolled: boolean) => {
    const m = paged() ? 'none' : fadeMask(scrolled);
    host.style.setProperty('mask-image', m);
    host.style.setProperty('-webkit-mask-image', m);
  };
  setFade(false);
  container.append(wrapper);

  const renderer = () => host.renderer;
  const palette = () => palettes[theme];
  const lineHeight = () => lineHeightFor(fontSize);
  /** The sections on screen: one, or the two pages of a fixed-layout spread. */
  const contents = () => renderer()?.getContents() ?? [];
  const current = () => contents()[0];
  const atEnd = () => {
    const r = renderer();
    return !!r && r.viewSize - r.end <= 2;
  };
  const atStart = () => {
    const r = renderer();
    return !!r && r.start <= 1;
  };

  const sectionIndexOf = (href: string): number => {
    if (!book) return -1;
    let path = href.split('#')[0] ?? '';
    try {
      path = decodeURI(path);
    } catch {
      /* keep as is */
    }
    path = path.replace(/^\.?\//, '');
    const secs = book.sections;
    let i = secs.findIndex((s) => s.id === path);
    if (i < 0) i = secs.findIndex((s) => s.id.endsWith('/' + path) || path.endsWith('/' + s.id));
    if (i < 0) {
      const base = path.split('/').pop();
      if (base) i = secs.findIndex((s) => s.id.split('/').pop() === base);
    }
    if (i < 0) {
      try {
        i = book.resolveHref(href)?.index ?? -1;
      } catch {
        i = -1;
      }
    }
    return i;
  };

  /** Map any href (server spine href, TOC href) to one foliate can resolve. */
  const normalizeHref = (href: string): string | number => {
    if (!book) return href;
    try {
      if (book.resolveHref(href)) return href;
    } catch {
      /* fall through */
    }
    const i = sectionIndexOf(href);
    if (i < 0) return href;
    const frag = href.split('#')[1];
    return frag ? `${book.sections[i]!.id}#${frag}` : i;
  };

  // ---- marks -------------------------------------------------------------------------

  /** Paginated: which column a line is in, and where that column's text starts and ends. */
  const columnOf = (r: { left: number }) => {
    const root = current()?.doc.documentElement;
    const cs = root?.ownerDocument.defaultView?.getComputedStyle(root);
    const page = renderer()?.size || 1;
    const wanted = parseFloat(cs?.columnWidth ?? '') || page;
    const width = page / Math.max(1, Math.round(page / wanted));
    const index = Math.floor((r.left + 1) / width);
    const left = index * width + SIDE_PADDING;
    return { index, left, right: left + width - SIDE_PADDING * 2 };
  };

  const addMark = (key: string, m: Mark) => {
    const c = contents().find((x) => x.index === m.index);
    if (!c?.overlayer) return;
    if (key === PLACE_KEY) {
      c.overlayer.add(key, m.range, drawPlace, {
        palette: palette(),
        textLeft: textLeftOf(c.doc),
        columnOf: paged() ? columnOf : null,
        lineHeight: lineHeight(),
      });
    } else c.overlayer.add(key, m.range, drawHit, { palette: palette() });
  };
  const clearPlace = () => {
    pinnedCfi = null;
    if (!place) return;
    place = null;
    current()?.overlayer?.remove(PLACE_KEY);
  };
  const clearHit = () => {
    hit = null;
    for (const c of contents()) c.overlayer?.remove(HIT_KEY);
  };
  const redrawMarks = () => {
    if (place) addMark(PLACE_KEY, place);
    if (hit) addMark(HIT_KEY, hit);
    highlights.draw();
    readAlong.redraw();
  };
  const anchorRange = (resolved: FoliateResolved | undefined): Range | null => {
    const c = current();
    if (!resolved || !c || c.index !== resolved.index || !resolved.anchor) return null;
    const a = resolved.anchor(c.doc);
    // NB: the anchor comes from the section iframe's realm, so `instanceof Range` is false.
    if (a && typeof a === 'object' && 'setStart' in a) return a as Range;
    if (a && typeof a === 'object' && 'nodeType' in a) {
      const r = c.doc.createRange();
      r.selectNodeContents(a as Element);
      return r;
    }
    return null;
  };
  const highlights = createHighlights({
    current,
    palette,
    theme: () => theme,
    rangeOf(cfi) {
      if (fixed || !book) return null;
      try {
        return anchorRange(host.resolveNavigation(cfi));
      } catch {
        return null; // not a place in this book
      }
    },
    signX(line) {
      if (paged()) return columnOf(line).right + 4;
      return current()!.doc.body.getBoundingClientRect().right - SIDE_PADDING + 4;
    },
  });
  const markPlace = (cfi: string) => {
    if (fixed) return; // the place is the page
    const resolved = host.resolveNavigation(cfi);
    const range = anchorRange(resolved);
    if (!range || !resolved) return;
    const point = range.cloneRange();
    point.collapse(true);
    const sentence = sentenceRangeAt(point) ?? range;
    place = { index: resolved.index, range: sentence };
    addMark(PLACE_KEY, place);
  };
  const markHit = (resolved: FoliateResolved | undefined) => {
    const range = anchorRange(resolved);
    if (!range || !resolved) return false;
    hit = { index: resolved.index, range };
    addMark(HIT_KEY, hit);
    return true;
  };

  // ---- styles --------------------------------------------------------------------------

  const applyLayout = () => {
    const r = renderer();
    if (!r || fixed) return;
    r.setAttribute('margin', `${paged() ? PAGE_MARGIN : lineHeight()}px`);
    r.setAttribute('max-inline-size', `${maxInlineSizeFor(fontSize)}px`);
  };
  const applyStyles = () => {
    wrapper.style.background = palette().bg;
    if (fixed) return; // the pages keep their own look
    const r = renderer();
    const height = paged() ? host.clientHeight - PAGE_MARGIN * 2 : r?.size || host.clientHeight;
    r?.setStyles(bookCss(theme, fontSize, height, paged()));
  };

  // ---- progress ------------------------------------------------------------------------

  const minutesLeftInChapter = (
    doc: Document,
    index: number,
    range?: Range,
  ): number | undefined => {
    if (!range || !book) return undefined;
    try {
      const start = doc.createRange();
      start.setStart(range.startContainer, range.startOffset);
      start.collapse(true);
      let endEl: Element | null = null;
      for (const frag of tocFragments.get(index) ?? []) {
        const el = book.getTOCFragment(doc, frag);
        if (el && start.comparePoint(el, 0) > 0) {
          endEl = el;
          break;
        }
      }
      const r = doc.createRange();
      r.setStart(range.startContainer, range.startOffset);
      const ui = doc.querySelector('[data-carrel-ui]');
      if (endEl) r.setEndBefore(endEl);
      else if (ui) r.setEndBefore(ui);
      else r.setEnd(doc.body, doc.body.childNodes.length);
      const words = countWords(r.toString());
      return words ? Math.max(1, Math.round(words / WORDS_PER_MINUTE)) : 0;
    } catch {
      return undefined;
    }
  };

  // ---- bookmarks -----------------------------------------------------------------------

  /** Null until they are given: nothing is told to a caller that knows no bookmarks. */
  let bookmarks: ReaderBookmark[] | null = null;
  let toldBookmarks: string | null = null;
  /** The CFI of everything on screen, from its first character to its last. */
  let shownCfi = '';
  const onThePage = (cfi: string): boolean => {
    try {
      if (fixed) return fixed.shown().some((i) => compare(cfi, host.getCFI(i)) === 0);
      // (The place just gone to can be a little above what the screen is said to start with.)
      if (compare(cfi, location!.locator.cfi) === 0) return true;
      return compare(cfi, collapse(shownCfi)) >= 0 && compare(cfi, collapse(shownCfi, true)) < 0;
    } catch {
      return false; // not a CFI
    }
  };
  const tellBookmarks = () => {
    if (!bookmarks || !location) return;
    const here = bookmarks.filter((b) => b.cfi && onThePage(b.cfi)).map((b) => b.id);
    const key = JSON.stringify(here);
    if (key === toldBookmarks) return;
    toldBookmarks = key;
    opts.onBookmarks?.(here);
  };

  const onRelocate = (e: Event) => {
    if (!book) return;
    const d = (e as CustomEvent<FoliateRelocateDetail>).detail;
    const c = current();
    const index = fixed ? fixed.page() : (d.section?.current ?? c?.index ?? 0);
    let cfi = fixed ? host.getCFI(index) : d.cfi;
    shownCfi = cfi;
    try {
      cfi = collapse(cfi);
    } catch {
      /* keep the range CFI */
    }
    if (pinnedCfi && !fixed) cfi = pinnedCfi;
    const r = renderer();
    // A swipe or a turn that ends where it began isn't a move.
    const stayed = !!r && location?.sectionIndex === index && Math.abs(r.start - lastStart) < 1;
    if (r) {
      lastStart = r.start;
      setFade(r.start > 1);
    }
    const tocItem = fixed ? host.getProgressOf(index).tocItem : d.tocItem;
    const raw = tocItem?.label?.replace(/\s+/g, ' ').trim() ?? '';
    const fraction = Math.min(1, Math.max(0, (fixed ? fixed.fraction() : d.fraction) ?? 0));
    const at = fixed ? undefined : d.range;
    location = {
      locator: {
        cfi,
        href: book.sections[index]?.id ?? '',
        fraction,
        ...(c &&
          at && { para: positionOf(paragraphsOf(c.doc), at.startContainer, at.startOffset).para }),
      },
      fraction,
      chapterLabel: prettyLabel(raw),
      chapterTitle: raw,
      minutesLeftInChapter: c ? minutesLeftInChapter(c.doc, index, d.range) : undefined,
      sectionIndex: index,
      sectionCount: book.sections.length,
      moved:
        !stayed &&
        (d.reason === 'navigation' || d.reason === undefined ? !showing : d.reason !== 'anchor'),
    };
    opts.onRelocate?.(location);
    tellBookmarks();
    highlights.onRelocate();
    if (selected) reportSoon(selected);
    readAlong.onRelocate();
  };

  // ---- per-section wiring --------------------------------------------------------------

  /** The last turn or scroll that is animated. Until it has ended, foliate ignores a jump or takes it along. */
  let moving: Promise<unknown> | undefined;
  const jumpAfterMoves = (r: FoliateView['renderer']) => {
    for (const way of ['next', 'prev'] as const) {
      const turn = r[way].bind(r);
      r[way] = (distance) => (moving = turn(distance));
    }
    // (The end of a swipe. It has ended when it is reported.)
    const snap = r.snap.bind(r);
    r.snap = (vx, vy) => {
      moving = new Promise((done) => r.addEventListener('relocate', done, { once: true }));
      snap(vx, vy);
    };
    const goTo = r.goTo.bind(r);
    r.goTo = async (target) => {
      await moving;
      return goTo(target);
    };
  };

  let turning = false;
  let nextTurn: 1 | -1 | 0 = 0;
  /** Paginated: turn one page. A turn asked for while one is animating follows it, unless they go elsewhere. */
  const turnPage = async (dir: 1 | -1): Promise<void> => {
    clearPlace();
    userMoved();
    if (turning) {
      nextTurn = dir;
      return;
    }
    turning = true;
    try {
      await (dir > 0 ? renderer()?.next() : renderer()?.prev());
    } catch (err) {
      console.warn('[reader] could not turn the page', err);
    } finally {
      turning = false;
    }
    const again = nextTurn;
    nextTurn = 0;
    if (again && !destroyed) await turnPage(again);
  };
  const jump = host.goTo.bind(host);
  host.goTo = (target) => {
    nextTurn = 0; // it was meant for the page they are leaving
    steps = 0;
    return jump(target);
  };
  /** Right-to-left books turn the other way. */
  const towards = (side: 'left' | 'right'): 1 | -1 =>
    (side === 'right') !== (book?.dir === 'rtl') ? 1 : -1;

  let wheelLock = 0;
  let wheelAcc = 0;
  let wheelLast = 0;
  let wheelStartedAtEdge: 1 | -1 | 0 = 0;
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey) return; // zooming
    clearPlace();
    userMoved();
    const now = e.timeStamp || performance.now();
    if (paged()) {
      // One page per flick: a trackpad's momentum mustn't turn several.
      if (now - wheelLast > 200) wheelAcc = 0;
      wheelLast = now;
      wheelAcc += Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (Math.abs(wheelAcc) < 50 || now < wheelLock) return;
      wheelLock = now + 400;
      void turnPage(wheelAcc > 0 ? 1 : -1);
      wheelAcc = 0;
      return;
    }
    if (now - wheelLast > 350) {
      // a new gesture: only an edge it *starts* at may turn the section
      wheelAcc = 0;
      wheelStartedAtEdge = atEnd() ? 1 : atStart() ? -1 : 0;
    }
    wheelLast = now;
    const dir = Math.sign(e.deltaY);
    if (!dir || dir !== wheelStartedAtEdge) return;
    wheelAcc += Math.abs(e.deltaY);
    if (wheelAcc > 300) {
      wheelAcc = 0;
      wheelStartedAtEdge = 0;
      void (dir > 0 ? renderer()?.next() : renderer()?.prev());
    }
  };

  let touch: { x: number; y: number; end: boolean; start: boolean } | null = null;
  let touchMoved = false;
  const onTouchStart = (e: TouchEvent) => {
    touchMoved = false;
    const t = e.changedTouches[0];
    // (A second finger is a pinch, not a swipe.)
    touch =
      t && e.touches.length < 2
        ? { x: t.screenX, y: t.screenY, end: atEnd(), start: atStart() }
        : null;
  };
  /** Pinched larger: a finger moves the page about then. */
  const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.05;
  const onTouchMove = (e: TouchEvent) => {
    touchMoved = true;
    const t = e.changedTouches[0];
    // A swipe turns the page here; the browser mustn't also take it for its own "back".
    if (fixed && touch && t && e.cancelable && !zoomed())
      if (Math.abs(touch.x - t.screenX) > Math.abs(touch.y - t.screenY)) e.preventDefault();
    clearPlace();
    userMoved();
  };
  /**
   * The paginator snaps to a page whenever a finger lifts. After a plain tap that would fight the page
   * turn the tap asked for, and report a move nobody made, so it only gets to see the end of a swipe.
   */
  const onTouchEndFirst = (e: TouchEvent) => {
    if (paged() && !touchMoved) e.stopImmediatePropagation();
  };
  const onTouchEnd = (e: TouchEvent) => {
    const t = e.changedTouches[0];
    const s = touch;
    touch = null;
    if (!t || !s) return;
    if (fixed) {
      const dx = s.x - t.screenX;
      if (zoomed() || hasSelection()) return;
      if (Math.abs(dx) > SWIPE && Math.abs(dx) > Math.abs(s.y - t.screenY))
        void turnPage(towards(dx > 0 ? 'right' : 'left'));
      return;
    }
    if (paged()) return; // the paginator turns pages on a swipe itself
    const dy = s.y - t.screenY;
    const threshold = 110;
    if (dy > threshold && s.end && atEnd()) void renderer()?.next();
    else if (dy < -threshold && s.start && atStart()) void renderer()?.prev();
  };

  const scrollBy = (dir: 1 | -1, unit: 'page' | 'line') => {
    const r = renderer();
    if (!r) return Promise.resolve();
    if (paged()) return turnPage(dir);
    clearPlace();
    userMoved();
    const lh = lineHeight();
    const distance =
      unit === 'page' ? Math.max(lh, Math.floor((r.size - lh * 2) / lh) * lh) : lh * 3;
    return dir > 0 ? r.next(distance) : r.prev(distance);
  };

  /** Steps that were asked for and aren't made yet. Forward counts up. */
  let steps = 0;
  let stepping = false;
  /** A screen on or back, for a button. Every press counts, also one made while the page still moves. */
  const step = async (dir: 1 | -1): Promise<void> => {
    steps += dir;
    if (stepping) return;
    stepping = true;
    try {
      while (steps && !destroyed) {
        // (The paginator ignores what is asked of it while it moves.)
        let last;
        do {
          last = moving;
          await last?.catch(() => {});
        } while (moving !== last);
        const next = Math.sign(steps) as 1 | -1 | 0;
        if (!next) break;
        steps -= next;
        await scrollBy(next, 'page');
      }
    } catch (err) {
      steps = 0;
      console.warn('[reader] could not move', err);
    } finally {
      stepping = false;
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = (e.target as Element | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    let handled = true;
    switch (e.key) {
      case 'ArrowDown':
        void scrollBy(1, 'line');
        break;
      case 'ArrowUp':
        void scrollBy(-1, 'line');
        break;
      case 'PageDown':
        void scrollBy(1, 'page');
        break;
      case 'PageUp':
        void scrollBy(-1, 'page');
        break;
      case ' ':
        void scrollBy(e.shiftKey ? -1 : 1, 'page');
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        handled = paged();
        if (handled) void turnPage(towards(e.key === 'ArrowRight' ? 'right' : 'left'));
        break;
      default:
        handled = false;
    }
    if (handled) e.preventDefault();
  };

  const emitTap = (clientX: number, clientY: number) => {
    const rect = host.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    opts.onTap?.({
      x: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
    });
  };
  /** A tap that wasn't on a link or a selection: turn the page, seek the read-along, or tell the app. */
  const onPlainTap = (clientX: number, clientY: number, seek?: () => boolean) => {
    if (paged()) {
      const rect = host.getBoundingClientRect();
      const x = (clientX - rect.left) / (rect.width || 1);
      // Reading along, the text itself is for choosing a sentence; only the very edges turn.
      const edge = readAlong.active ? 0.08 : 0.25;
      if (x < edge || x > 1 - edge) {
        void turnPage(towards(x < edge ? 'left' : 'right'));
        return;
      }
    }
    if (seek?.()) return;
    const id = highlights.at(clientX, clientY);
    if (id) opts.onHighlight?.(id);
    else emitTap(clientX, clientY);
  };

  const hasSelection = () =>
    contents().some(({ doc }) => {
      const sel = doc.getSelection();
      return !!sel && !sel.isCollapsed && !!sel.toString().trim();
    });
  /** Where a section's own document is in the window. A fixed-layout page is scaled to fit the screen. */
  const frameOf = (doc: Document) => {
    const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
    const box = frame?.getBoundingClientRect();
    return {
      left: box?.left ?? 0,
      top: box?.top ?? 0,
      scale: box && frame?.offsetWidth ? box.width / frame.offsetWidth : 1,
    };
  };
  /** Where the selection can be seen, 0..1 across the reader. */
  const onScreen = (doc: Document, range: Range): SelectionEvent['at'] => {
    const { left, top, scale } = frameOf(doc);
    const lines = lineBoxes(
      textRangesIn(doc, range).flatMap((r) => Array.from(r.getClientRects())),
    ).map((l) => ({
      left: left + l.left * scale,
      right: left + l.right * scale,
      top: top + l.top * scale,
      bottom: top + l.bottom * scale,
    }));
    return linesInView(lines, host.getBoundingClientRect());
  };
  /** How far through the book a place in a section is, by the length of its text. */
  /** Where a highlight is, as it is kept. */
  const placeOf = (index: number, { range, through }: { range: Range; through: number }) => ({
    locator: { cfi: host.getCFI(index, range) },
    fraction: fractionAt(index, through),
    label: prettyLabel(host.getProgressOf(index, range).tocItem?.label ?? ''),
  });
  const fractionAt = (index: number, through: number) => {
    const sizes = book!.sections.map((s) => (s.linear === 'no' ? 0 : s.size));
    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    return (sum(sizes.slice(0, index)) + through * sizes[index]!) / (sum(sizes) || 1);
  };
  /** The section something is selected in. */
  let selected: { doc: Document; index: number } | null = null;
  /** A mouse button is down: they are still selecting. */
  let dragging = false;
  let selectionTimer: ReturnType<typeof setTimeout> | undefined;
  const reportSoon = (where: { doc: Document; index: number }) => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => reportSelection(where), 200);
  };
  const reportSelection = ({ doc, index }: { doc: Document; index: number }) => {
    if (destroyed || dragging || !contents().some((c) => c.doc === doc)) return;
    const sel = doc.getSelection();
    const text = sel && !sel.isCollapsed ? sel.toString().replace(/\s+/g, ' ').trim() : '';
    if (!text || !sel?.rangeCount || !book) {
      if (selected) opts.onSelect?.(null);
      selected = null;
      return;
    }
    const range = sel.getRangeAt(0);
    const kept = fixed ? null : selectedText(doc, range);
    let event: SelectionEvent;
    try {
      event = {
        text: (kept?.text ?? text).slice(0, 5000),
        cfi: collapse(host.getCFI(index, range)),
        href: book.sections[index]?.id ?? '',
        at: onScreen(doc, range),
        highlight: kept
          ? {
              ...placeOf(index, kept),
              before: kept.before,
              after: kept.after,
            }
          : undefined,
      };
    } catch {
      return;
    }
    selected = { doc, index };
    opts.onSelect?.(event);
  };

  const isInteractive = (t: EventTarget | null) =>
    !!(t as Element | null)?.closest?.(
      'a[href], button, input, textarea, select, label, audio, video, [data-carrel-ui]',
    );

  const onSectionLoad = (e: Event) => {
    const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail;
    opts.onSection?.(doc);
    doc.addEventListener('wheel', onWheel, { passive: true });
    doc.addEventListener('touchstart', onTouchStart, { passive: true });
    doc.addEventListener('touchmove', onTouchMove, { passive: !fixed });
    doc.addEventListener('touchend', onTouchEndFirst, { capture: true, passive: true });
    doc.addEventListener('touchend', onTouchEnd, { passive: true });
    doc.addEventListener('keydown', onKey);
    if (selected) {
      selected = null;
      opts.onSelect?.(null);
    }
    doc.addEventListener('selectionchange', () => reportSoon({ doc, index }));
    // A tap that puts a selection away does only that.
    let hadSelection = false;
    doc.addEventListener('pointerdown', (ev) => {
      hadSelection = hasSelection();
      dragging = ev.pointerType === 'mouse';
    });
    doc.addEventListener('pointerup', () => {
      if (dragging) reportSoon({ doc, index });
      dragging = false;
    });
    doc.addEventListener('click', (ev: MouseEvent) => {
      const dismissed = hadSelection;
      hadSelection = false;
      if (isInteractive(ev.target) || dismissed || hasSelection()) return;
      const { left, top, scale } = frameOf(doc);
      const x = left + ev.clientX * scale;
      const y = top + ev.clientY * scale;
      onPlainTap(x, y, () =>
        readAlong.active ? readAlong.onClick(doc, index, ev.clientX, ev.clientY, ev.target) : false,
      );
    });
    // "Continue" control at the end of the section (appended last so no CFI changes).
    if (book && doc.body && !fixed) {
      let next = -1;
      for (let i = index + 1; i < book.sections.length; i++) {
        if (book.sections[i]?.linear !== 'no') {
          next = i;
          break;
        }
      }
      if (next >= 0) {
        const wrap = doc.createElement('div');
        wrap.setAttribute('data-carrel-ui', 'next');
        wrap.setAttribute('role', 'navigation');
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.append('Continue reading');
        const label = tocLabelBySection.get(next);
        if (label) {
          const span = doc.createElement('span');
          span.textContent = label;
          btn.append(span);
        }
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          clearPlace();
          void renderer()?.nextSection();
        });
        wrap.append(btn);
        doc.body.append(wrap);
      }
    }
  };

  // ---- open ----------------------------------------------------------------------------

  /** The start of a paragraph as the server counts them. Null for the first (the top of its section) or an unknown one. */
  const paragraphCfi = async ({ href, para }: ReaderLocator): Promise<string | null> => {
    if (!href || !para || fixed) return null;
    const index = sectionIndexOf(href);
    try {
      const doc = await book?.sections[index]?.createDocument?.();
      const p = doc && paragraphsOf(doc).paras[para];
      const range = p && paragraphRange(p);
      return range ? collapse(host.getCFI(index, range)) : null;
    } catch (err) {
      console.warn('[reader] could not find a paragraph', err);
      return null;
    }
  };

  const openAt = async (start: ReaderLocator | null | undefined) => {
    const cfi = start?.cfi ?? (start && (await paragraphCfi(start)));
    if (cfi && CFI_RE.test(cfi)) {
      try {
        const at = host.resolveNavigation(cfi);
        if (at && (!fixed || book?.sections[at.index])) {
          pinnedCfi = cfi;
          await host.init({ lastLocation: cfi });
          markPlace(cfi);
          return;
        }
      } catch (err) {
        console.warn('[reader] could not open at saved CFI', err);
      }
    }
    if (start?.href) {
      const target = normalizeHref(start.href);
      if (await host.goTo(target)) return;
    }
    if (typeof start?.fraction === 'number' && start.fraction > 0) {
      if (fixed) await host.goTo(fixed.pageAt(start.fraction));
      else await host.init({ lastLocation: { fraction: start.fraction } });
      return;
    }
    if (fixed) {
      await host.goTo(0); // the cover is part of a picture book
      return;
    }
    // Start of the text: the bodymatter landmark, else skip a cover-only first section.
    const b = book!;
    const landmark = b.landmarks?.find(
      (m) => m.type?.includes('bodymatter') || m.type?.includes('text'),
    );
    if (landmark?.href && (await host.goTo(landmark.href))) return;
    const linear = b.sections.map((s, i) => [s, i] as const).filter(([s]) => s.linear !== 'no');
    const first = linear.find(([s]) => s.size > 2000) ?? linear[0];
    await host.goTo(first ? first[1] : 0);
  };

  const download = async () => {
    const res = await (opts.fetch ?? fetch)(opts.bookUrl);
    if (!res.ok) throw new Error(`Couldn't download the book (HTTP ${res.status}).`);
    const blob = await res.blob();
    if (destroyed) return;
    const file = new File([blob], 'book.epub', { type: 'application/epub+zip' });
    return makeBook(file);
  };

  const ready = (async () => {
    const [downloaded, start] = await Promise.all([download(), opts.start]);
    if (!downloaded || destroyed) return;
    book = downloaded;
    cleanBook(book);
    if (isFixed(book)) await prepareFixed(book);
    await host.open(book);
    const r = renderer();
    if (isFixed(book)) {
      fixed = adaptFixed(r, book);
      setFade(false);
    } else {
      r.setAttribute('flow', flow);
      r.setAttribute('gap', '0%');
      r.setAttribute('animated', '');
      jumpAfterMoves(r);
    }
    applyLayout();
    applyStyles();

    // TOC
    const flat: ReaderTocItem[] = [];
    const walk = (items: FoliateTocItem[] | null | undefined, level: number) => {
      for (const item of items ?? []) {
        const label = prettyLabel(item.label);
        if (item.href) {
          flat.push({ label, href: item.href, level });
          const [id, frag] = book!.splitTOCHref(item.href);
          const idx = book!.sections.findIndex((s) => s.id === id);
          if (idx >= 0) {
            if (frag) {
              const list = tocFragments.get(idx) ?? [];
              list.push(frag);
              tocFragments.set(idx, list);
            }
            if (!tocLabelBySection.has(idx)) tocLabelBySection.set(idx, label);
          }
        }
        walk(item.subitems, level + 1);
      }
    };
    walk(book.toc, 0);
    toc = flat;

    listen(host, 'load', onSectionLoad);
    listen(host, 'relocate', onRelocate);
    listen(r, 'scroll', () => {
      setFade(r.start > 1);
      // Any scroll that isn't the paginator re-anchoring (which relocates first) is the reader's.
      if (Math.abs(r.start - lastStart) > 2 && performance.now() > autoMoveUntil) {
        userMoved();
        if (place || pinnedCfi) clearPlace();
      }
    });
    listen(host, 'wheel', onWheel, { passive: true });
    // Touches on the margins, outside the page's own document.
    listen(host, 'touchstart', () => (touchMoved = false), { capture: true, passive: true });
    listen(host, 'touchmove', () => (touchMoved = true), { capture: true, passive: true });
    listen(host, 'touchend', onTouchEndFirst, { capture: true, passive: true });
    if (fixed) {
      listen(host, 'touchstart', onTouchStart, { passive: true });
      listen(host, 'touchmove', onTouchMove, { passive: false });
      listen(host, 'touchend', onTouchEnd, { passive: true });
    }
    let lastHeight = host.clientHeight;
    const ro = new ResizeObserver(() => {
      if (Math.abs(host.clientHeight - lastHeight) < 40) return;
      lastHeight = host.clientHeight;
      applyStyles();
    });
    ro.observe(host);
    cleanups.push(() => ro.disconnect());
    listen(host, 'click', (e: MouseEvent) => {
      if (e.target === host) onPlainTap(e.clientX, e.clientY);
    });

    opts.onToc?.(toc);
    if (destroyed) return;
    await show(() => openAt(start));
    if (destroyed) return;
    opts.onReady?.({
      title: formatTitle(book.metadata?.title),
      sectionCount: book.sections.length,
      layout: fixed ? 'fixed' : 'reflowable',
    });
  })();
  ready.catch((err: unknown) => {
    if (destroyed) return;
    const error = err instanceof Error ? err : new Error(String(err));
    if (opts.onError) opts.onError(error);
    else console.error('[reader]', error);
  });

  // ---- read-along ----------------------------------------------------------------------

  const readAlong = createReadAlong({
    ready,
    host,
    book: () => book,
    renderer,
    current,
    palette,
    lineHeight,
    sectionIndexOf,
    location: () => location,
    lastUserMove: () => lastUserMove,
    async autoMove(move) {
      clearPlace();
      autoMoveUntil = Infinity;
      try {
        await move();
      } finally {
        // The scroll events of the move arrive after it; give them a moment.
        autoMoveUntil = performance.now() + 400;
      }
    },
    onSeek: (e) => opts.onReadAlongSeek?.(e),
  });

  // ---- search --------------------------------------------------------------------------

  const matcherFor = () => {
    const lang = book?.metadata?.language;
    const defaultLocale = (Array.isArray(lang) ? lang[0] : lang) || 'en';
    return searchMatcher(textWalker, { defaultLocale });
  };

  async function* search(query: string, signal?: AbortSignal): AsyncGenerator<SearchHit> {
    await ready;
    const q = query.replace(/\s+/g, ' ').trim();
    if (!book || !q) return;
    const matcher = matcherFor();
    for (const [index, section] of book.sections.entries()) {
      if (destroyed || signal?.aborted) return;
      if (!section.createDocument) continue;
      const doc = await section.createDocument();
      for (const { range, excerpt } of matcher(doc, q)) {
        const raw = host.getProgressOf(index, range).tocItem?.label ?? '';
        yield {
          cfi: host.getCFI(index, range),
          excerpt: `${excerpt.pre}${excerpt.match}${excerpt.post}`,
          pre: excerpt.pre,
          match: excerpt.match,
          post: excerpt.post,
          chapterLabel: prettyLabel(raw),
          href: section.id,
        };
      }
    }
  }

  const findHighlights: ReaderHandle['findHighlights'] = async (passages) => {
    await ready;
    const sections = book!.sections;
    const found = await findPassages(
      passages,
      fixed ? 0 : sections.length, // (None can be drawn in a fixed layout.)
      async (i) => {
        if (destroyed) throw new Error('Closed');
        const doc = await sections[i]!.createDocument?.();
        return doc ? textOfSection(doc) : '';
      },
      fractionAt,
    );
    const answer: Awaited<ReturnType<ReaderHandle['findHighlights']>> = [];
    for (const { id } of passages) {
      const at = found.get(id);
      const doc = at && (await sections[at.part]!.createDocument!());
      answer.push({ id, place: doc ? placeOf(at.part, passageIn(doc, at.from, at.to)) : null });
    }
    return answer;
  };

  const findInSection = async (index: number, phrase: string): Promise<string | null> => {
    const section = book?.sections[index];
    if (!section?.createDocument) return null;
    const doc = await section.createDocument();
    const matcher = matcherFor();
    for (const candidate of phraseCandidates(phrase)) {
      const first = matcher(doc, candidate).next();
      if (!first.done && first.value) return host.getCFI(index, first.value.range);
    }
    return null;
  };

  // ---- handle --------------------------------------------------------------------------

  const goTo = async (target: ReaderLocator | string, goOpts?: GoToOptions) => {
    await ready;
    await (goOpts?.highlight ? show(() => goToNow(target, goOpts)) : goToNow(target, goOpts));
  };
  const goToNow = async (target: ReaderLocator | string, goOpts?: GoToOptions) => {
    if (!book) return;
    // (First, because a turn still reports where it ends.)
    nextTurn = 0;
    steps = 0;
    await moving;
    clearPlace();
    userMoved();
    let nav: string | number | { fraction: number } | null = null;
    if (typeof target === 'string') nav = CFI_RE.test(target) ? target : normalizeHref(target);
    else if (target.cfi) nav = target.cfi;
    else if (target.href) nav = (await paragraphCfi(target)) ?? normalizeHref(target.href);
    else if (typeof target.fraction === 'number')
      nav = fixed ? fixed.pageAt(target.fraction) : { fraction: target.fraction };
    if (nav == null) return;
    // (A highlight's place is a range. The place in the book is where it starts.)
    if (typeof nav === 'string' && nav.includes(',') && CFI_RE.test(nav) && !goOpts?.highlight)
      nav = collapse(nav);
    if (!goOpts?.highlight && typeof nav === 'string' && CFI_RE.test(nav)) pinnedCfi = nav;
    const resolved = await host.goTo(nav);
    if (goOpts?.highlight) {
      clearHit();
      if (markHit(resolved) && hit) await showContextAbove(hit.range);
    }
  };

  /**
   * The paginator puts a target at the top of the screen. For search hits, re-anchor a few
   * lines higher so the hit sits with some context above it (and stays there on reflow).
   */
  const showContextAbove = async (range: Range) => {
    const c = current();
    const r = renderer();
    if (!c || !r || !r.scrolled) return; // a page shows the hit with what is around it
    const rect = Array.from(range.getClientRects()).find((x) => x.width > 0 && x.height > 0);
    if (!rect) return;
    const lh = lineHeight();
    const lines = Math.max(1, Math.min(6, Math.floor((r.size * 0.25) / lh)));
    const y = rect.top + rect.height / 2 - lines * lh;
    if (y <= lh) {
      await r.scrollToAnchor(0);
      return;
    }
    const doc = c.doc as Document & {
      caretRangeFromPoint?(x: number, y: number): Range | null;
      caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null;
    };
    const x = textLeftOf(doc) + 2;
    let caret: Range | null = null;
    if (doc.caretRangeFromPoint) caret = doc.caretRangeFromPoint(x, y);
    else if (doc.caretPositionFromPoint) {
      const pos = doc.caretPositionFromPoint(x, y);
      if (pos) {
        caret = doc.createRange();
        caret.setStart(pos.offsetNode, pos.offset);
      }
    }
    // (In a picture it would be the top of that, and the hit could be out of sight.)
    if (caret?.startContainer.nodeType === Node.TEXT_NODE) await r.scrollToAnchor(caret);
  };

  const readAlongHandle: ReadAlongHandle = {
    setSpans: (spans, granularity) => readAlong.setSpans(spans, granularity),
    highlight: (index) => {
      // The read-along rule replaces the saved-place mark.
      if (index != null) clearPlace();
      return readAlong.highlight(index);
    },
    spokenAt: (ms) => readAlong.spokenAt(ms),
    spanAt: (locator) => readAlong.spanAt(locator),
    textOf: (index) => readAlong.textOf(index),
    isOnScreen: (index) => readAlong.isOnScreen(index),
    clear: () => readAlong.clear(),
    get active() {
      return readAlong.active;
    },
    get current() {
      return readAlong.current;
    },
  };

  const handle: ReaderHandle = {
    ready,
    goTo,
    search,
    flush: () => renderer()?.reportScroll?.(),
    async goToFirstMatch(href, phrase) {
      await ready;
      if (!book) return false;
      const index = sectionIndexOf(href);
      if (index < 0) return false;
      const cfi = await findInSection(index, phrase);
      if (cfi) {
        await goTo(cfi, { highlight: true });
        return true;
      }
      clearPlace();
      await show(() => host.goTo(normalizeHref(href)));
      return false;
    },
    async highlightPhrase(text) {
      await ready;
      const index = current()?.index;
      if (index == null) return false;
      const cfi = await findInSection(index, text);
      if (!cfi) return false;
      clearHit();
      return markHit(host.resolveNavigation(cfi));
    },
    clearHighlights() {
      clearHit();
    },
    setBookmarks(next) {
      bookmarks = next;
      toldBookmarks = null;
      tellBookmarks();
    },
    setHighlights: (next) => highlights.set(next),
    findHighlights,
    setTheme(t) {
      if (!palettes[t]) return;
      theme = t;
      applyStyles();
      requestAnimationFrame(redrawMarks);
    },
    setFontSize(px) {
      const next = clampFont(px);
      if (next === fontSize) return;
      fontSize = next;
      applyLayout();
      applyStyles();
      setTimeout(redrawMarks, 50);
    },
    get flow() {
      return paged() ? 'paginated' : 'scrolled';
    },
    setFlow(next) {
      if (next !== 'scrolled' && next !== 'paginated') return;
      if (next === flow) return;
      flow = next;
      if (fixed) return;
      applyLayout();
      applyStyles();
      const r = renderer();
      r?.setAttribute('flow', flow);
      if (r) setFade(r.start > 1);
      setTimeout(redrawMarks, 50);
    },
    clearSelection() {
      for (const { doc } of contents()) doc.getSelection()?.removeAllRanges();
    },
    async nextSection() {
      await ready;
      clearPlace();
      userMoved();
      await renderer()?.nextSection();
    },
    async prevSection() {
      await ready;
      clearPlace();
      userMoved();
      await renderer()?.prevSection();
    },
    scroll(dir, unit = 'page') {
      return scrollBy(dir, unit);
    },
    step,
    turn(side) {
      return turnPage(towards(side));
    },
    get location() {
      return location;
    },
    get toc() {
      return toc;
    },
    readAlong: readAlongHandle,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(selectionTimer);
      readAlong.clear();
      fixed?.close();
      for (const fn of cleanups.splice(0)) fn();
      try {
        host.close();
      } catch {
        /* not open yet */
      }
      wrapper.remove();
    },
  };
  return handle;
}
