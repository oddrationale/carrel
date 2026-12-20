import { makeBook } from '../vendor/foliate-js/view.js';
import type {
  FoliateBook,
  FoliateRelocateDetail,
  FoliateResolved,
  FoliateTocItem,
  FoliateView,
} from '../vendor/foliate-js/view.js';
import { collapse } from '../vendor/foliate-js/epubcfi.js';
import { searchMatcher } from '../vendor/foliate-js/search.js';
import { textWalker } from '../vendor/foliate-js/text-walker.js';
import { prettyLabel } from './labels.js';
import { drawHit, drawPlace, sentenceRangeAt, textLeftOf } from './marks.js';
import { createReadAlong } from './read-along.js';
import {
  DEFAULT_FONT_SIZE,
  bookCss,
  fadeMask,
  lineHeightFor,
  maxInlineSizeFor,
  palettes,
} from './theme.js';
import type {
  GoToOptions,
  ReadAlongHandle,
  ReaderHandle,
  ReaderLocator,
  ReaderOptions,
  ReaderTheme,
  ReaderTocItem,
  RelocateEvent,
  SearchHit,
} from './types.js';

export type * from './types.js';
export { prettyLabel } from './labels.js';
export { palettes } from './theme.js';

const WORDS_PER_MINUTE = 250;
const PLACE_KEY = 'carrel-place';
const HIT_KEY = 'carrel-hit';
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
 * Open an EPUB in `container` (scrolled layout, Carrel typography).
 * Returns a handle immediately; `handle.ready` resolves when the first place is shown.
 */
export function createReader(container: HTMLElement, opts: ReaderOptions): ReaderHandle {
  let theme: ReaderTheme = opts.theme ?? 'light';
  let fontSize = clampFont(opts.fontSize ?? DEFAULT_FONT_SIZE);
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
    const m = fadeMask(scrolled);
    host.style.setProperty('mask-image', m);
    host.style.setProperty('-webkit-mask-image', m);
  };
  setFade(false);
  container.append(wrapper);

  const renderer = () => host.renderer;
  const palette = () => palettes[theme];
  const lineHeight = () => lineHeightFor(fontSize);
  const current = () => renderer()?.getContents()[0];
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

  const addMark = (key: string, m: Mark) => {
    const c = current();
    if (!c?.overlayer || c.index !== m.index) return;
    if (key === PLACE_KEY) {
      c.overlayer.add(key, m.range, drawPlace, {
        palette: palette(),
        textLeft: textLeftOf(c.doc),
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
    current()?.overlayer?.remove(HIT_KEY);
  };
  const redrawMarks = () => {
    if (place) addMark(PLACE_KEY, place);
    if (hit) addMark(HIT_KEY, hit);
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
  const markPlace = (cfi: string) => {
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
    if (!r) return;
    r.setAttribute('margin', `${lineHeight()}px`);
    r.setAttribute('max-inline-size', `${maxInlineSizeFor(fontSize)}px`);
  };
  const applyStyles = () => {
    wrapper.style.background = palette().bg;
    const r = renderer();
    r?.setStyles(bookCss(theme, fontSize, r.size || host.clientHeight));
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

  const onRelocate = (e: Event) => {
    if (!book) return;
    const d = (e as CustomEvent<FoliateRelocateDetail>).detail;
    const c = current();
    const index = d.section?.current ?? c?.index ?? 0;
    let cfi = d.cfi;
    try {
      cfi = collapse(d.cfi);
    } catch {
      /* keep the range CFI */
    }
    if (pinnedCfi) cfi = pinnedCfi;
    const r = renderer();
    if (r) {
      lastStart = r.start;
      setFade(r.start > 1);
    }
    const raw = d.tocItem?.label?.replace(/\s+/g, ' ').trim() ?? '';
    const fraction = Math.min(1, Math.max(0, d.fraction ?? 0));
    location = {
      locator: { cfi, href: book.sections[index]?.id ?? '', fraction },
      fraction,
      chapterLabel: prettyLabel(raw),
      chapterTitle: raw,
      minutesLeftInChapter: c ? minutesLeftInChapter(c.doc, index, d.range) : undefined,
      sectionIndex: index,
      sectionCount: book.sections.length,
    };
    opts.onRelocate?.(location);
    readAlong.onRelocate();
  };

  // ---- per-section wiring --------------------------------------------------------------

  let wheelAcc = 0;
  let wheelLast = 0;
  let wheelStartedAtEdge: 1 | -1 | 0 = 0;
  const onWheel = (e: WheelEvent) => {
    clearPlace();
    userMoved();
    const now = e.timeStamp || performance.now();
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

  let touch: { y: number; end: boolean; start: boolean } | null = null;
  const onTouchStart = (e: TouchEvent) => {
    const t = e.changedTouches[0];
    if (t) touch = { y: t.screenY, end: atEnd(), start: atStart() };
  };
  const onTouchMove = () => {
    clearPlace();
    userMoved();
  };
  const onTouchEnd = (e: TouchEvent) => {
    const t = e.changedTouches[0];
    const s = touch;
    touch = null;
    if (!t || !s) return;
    const dy = s.y - t.screenY;
    const threshold = 110;
    if (dy > threshold && s.end && atEnd()) void renderer()?.next();
    else if (dy < -threshold && s.start && atStart()) void renderer()?.prev();
  };

  const scrollBy = (dir: 1 | -1, unit: 'page' | 'line') => {
    const r = renderer();
    if (!r) return Promise.resolve();
    clearPlace();
    userMoved();
    const lh = lineHeight();
    const distance =
      unit === 'page' ? Math.max(lh, Math.floor((r.size - lh * 2) / lh) * lh) : lh * 3;
    return dir > 0 ? r.next(distance) : r.prev(distance);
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
  const isInteractive = (t: EventTarget | null) =>
    !!(t as Element | null)?.closest?.(
      'a[href], button, input, textarea, select, label, audio, video, [data-carrel-ui]',
    );

  const onSectionLoad = (e: Event) => {
    const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail;
    const win = doc.defaultView;
    doc.addEventListener('wheel', onWheel, { passive: true });
    doc.addEventListener('touchstart', onTouchStart, { passive: true });
    doc.addEventListener('touchmove', onTouchMove, { passive: true });
    doc.addEventListener('touchend', onTouchEnd, { passive: true });
    doc.addEventListener('keydown', onKey);
    doc.addEventListener('click', (ev: MouseEvent) => {
      if (isInteractive(ev.target)) return;
      const sel = doc.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
      if (readAlong.active && readAlong.onClick(doc, index, ev.clientX, ev.clientY, ev.target))
        return;
      const frame = win?.frameElement?.getBoundingClientRect();
      emitTap((frame?.left ?? 0) + ev.clientX, (frame?.top ?? 0) + ev.clientY);
    });
    // "Continue" control at the end of the section (appended last so no CFI changes).
    if (book && doc.body) {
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

  const openAt = async (start: ReaderLocator | null | undefined) => {
    if (start?.cfi && CFI_RE.test(start.cfi)) {
      try {
        if (host.resolveNavigation(start.cfi)) {
          pinnedCfi = start.cfi;
          await host.init({ lastLocation: start.cfi });
          markPlace(start.cfi);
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
      await host.init({ lastLocation: { fraction: start.fraction } });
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

  const ready = (async () => {
    const res = await (opts.fetch ?? fetch)(opts.bookUrl);
    if (!res.ok) throw new Error(`Couldn't download the book (HTTP ${res.status}).`);
    const blob = await res.blob();
    if (destroyed) return;
    const file = new File([blob], 'book.epub', { type: 'application/epub+zip' });
    book = await makeBook(file);
    if (destroyed) return;
    await host.open(book);
    const r = renderer();
    r.setAttribute('flow', 'scrolled');
    r.setAttribute('gap', '0%');
    r.setAttribute('animated', '');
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
    let lastHeight = host.clientHeight;
    const ro = new ResizeObserver(() => {
      if (Math.abs(host.clientHeight - lastHeight) < 40) return;
      lastHeight = host.clientHeight;
      applyStyles();
    });
    ro.observe(host);
    cleanups.push(() => ro.disconnect());
    listen(host, 'click', (e: MouseEvent) => {
      if (e.target === host) emitTap(e.clientX, e.clientY);
    });

    opts.onToc?.(toc);
    await openAt(opts.start);
    if (destroyed) return;
    opts.onReady?.({
      title: formatTitle(book.metadata?.title),
      sectionCount: book.sections.length,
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

  async function* search(query: string): AsyncGenerator<SearchHit> {
    await ready;
    const q = query.replace(/\s+/g, ' ').trim();
    if (!book || !q) return;
    const matcher = matcherFor();
    for (const [index, section] of book.sections.entries()) {
      if (destroyed) return;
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
    if (!book) return;
    clearPlace();
    userMoved();
    let nav: string | number | { fraction: number } | null = null;
    if (typeof target === 'string') nav = CFI_RE.test(target) ? target : normalizeHref(target);
    else if (target.cfi) nav = target.cfi;
    else if (target.href) nav = normalizeHref(target.href);
    else if (typeof target.fraction === 'number') nav = { fraction: target.fraction };
    if (nav == null) return;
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
    if (!c || !r) return;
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
    if (caret) await r.scrollToAnchor(caret);
  };

  const readAlongHandle: ReadAlongHandle = {
    setSpans: (spans, granularity) => readAlong.setSpans(spans, granularity),
    highlight: (index) => {
      // The read-along rule replaces the saved-place mark.
      if (index != null) clearPlace();
      return readAlong.highlight(index);
    },
    spanAt: (locator) => readAlong.spanAt(locator),
    textOf: (index) => readAlong.textOf(index),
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
      await host.goTo(normalizeHref(href));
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
      readAlong.clear();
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
