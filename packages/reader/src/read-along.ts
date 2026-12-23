/**
 * Read-along: shows the span the narration is speaking (calm `spoken` tint + 3px accent rule in the
 * left margin), keeps it in view, finds the span to start from, and turns taps into seeks.
 * Spans address text as the server does (spine href + paragraph index + optional character
 * offsets); src/paragraphs.ts maps that onto the section's DOM.
 */
import type {
  FoliateBook,
  FoliateContent,
  FoliateOverlayer,
  FoliatePaginator,
  FoliateView,
} from '../vendor/foliate-js/view.js';
import { drawSpoken, lineBoxes, textLeftOf } from './marks.js';
import {
  type Paragraph,
  type ParagraphIndex,
  paragraphRange,
  paragraphTextRanges,
  paragraphsOf,
  positionOf,
  topBlockOf,
} from './paragraphs.js';
import type { Palette } from './theme.js';
import type {
  ReadAlongGranularity,
  ReadAlongHandle,
  ReadAlongSeekEvent,
  ReadAlongSpan,
  ReaderLocator,
  RelocateEvent,
} from './types.js';

const KEY = 'carrel-spoken';
/** After the reader scrolls or turns a page, the page doesn't follow the voice for this long. */
export const QUIET_MS = 4000;
/** Where a span that left the comfortable band is put: this far down the screen (prototype: 33%). */
const FOLLOW_AT = 0.33;
const BAND = [0.3, 0.7] as const;
const FADE_MS = 200;
/** Move on this long before the voice gets to the words, so the page is there when it does. */
const LEAD_MS = 250;
/** Scrolling: the voice may get this far down the screen inside one long span. */
const FOLLOW_TO = 0.8;

export interface ReadAlongContext {
  ready: Promise<void>;
  host: FoliateView;
  book(): FoliateBook | null;
  renderer(): FoliatePaginator | undefined;
  current(): FoliateContent | undefined;
  palette(): Palette;
  lineHeight(): number;
  sectionIndexOf(href: string): number;
  location(): RelocateEvent | null;
  /** `performance.now()` of the reader's last own scroll / page turn. */
  lastUserMove(): number;
  /**
   * Read-along moves the page: drop the saved-place mark and the pinned CFI, and don't count the
   * scrolling this causes as the reader's.
   */
  autoMove(move: () => Promise<void>): Promise<void>;
  onSeek?(e: ReadAlongSeekEvent): void;
}

export interface ReadAlongController extends ReadAlongHandle {
  /** After any relocate: draw the highlight if its section just came into view. */
  onRelocate(): void;
  /** A click in a section document. Returns true if it became a seek. */
  onClick(
    doc: Document,
    sectionIndex: number,
    clientX: number,
    clientY: number,
    target: EventTarget | null,
  ): boolean;
  /** Theme, type size or flow changed. */
  redraw(): void;
}

interface Geometry {
  para: Paragraph;
  /** The whole span. */
  range: Range;
  /** One per text node: their rects are the span's line boxes. */
  textRanges: Range[];
}

type CaretDoc = Document & {
  caretRangeFromPoint?(x: number, y: number): Range | null;
  caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null;
};

const caretAt = (doc: Document, x: number, y: number): Range | null => {
  const d = doc as CaretDoc;
  if (d.caretRangeFromPoint) return d.caretRangeFromPoint(x, y);
  const pos = d.caretPositionFromPoint?.(x, y);
  if (!pos) return null;
  const r = doc.createRange();
  r.setStart(pos.offsetNode, pos.offset);
  return r;
};

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const fade = (el: Element | null | undefined, from: number, to: number) =>
  (el as (Element & { animate?: Element['animate'] }) | null)?.animate?.(
    [{ opacity: from }, { opacity: to }],
    { duration: FADE_MS, easing: 'ease-out' },
  );

export function createReadAlong(ctx: ReadAlongContext): ReadAlongController {
  let spans: ReadAlongSpan[] = [];
  let granularity: ReadAlongGranularity = 'phrase';
  /** Section index per span (-1 = unknown href); resolved once the book is open. */
  let sectionOf: number[] | null = null;
  let currentIndex: number | null = null;
  /** The overlayer and span the highlight is drawn on now. */
  let drawn: { overlayer: FoliateOverlayer; index: number } | null = null;
  let token = 0;
  let queue: Promise<void> = Promise.resolve();
  /** Parsed documents of sections that are not on screen (for spanAt / textOf). */
  const docs = new Map<number, Promise<Document | null>>();

  const sections = (): number[] => {
    if (!sectionOf && ctx.book()) {
      const byHref = new Map<string, number>();
      sectionOf = spans.map((s) => {
        if (!s.href || s.para < 0) return -1;
        let i = byHref.get(s.href);
        if (i == null) {
          i = ctx.sectionIndexOf(s.href);
          byHref.set(s.href, i);
        }
        return i;
      });
    }
    return sectionOf ?? [];
  };

  const docFor = (index: number): Promise<Document | null> => {
    const c = ctx.current();
    if (c?.index === index) return Promise.resolve(c.doc);
    let p = docs.get(index);
    if (!p) {
      const section = ctx.book()?.sections[index];
      p = section?.createDocument
        ? section.createDocument().catch(() => null)
        : Promise.resolve(null);
      docs.set(index, p);
      while (docs.size > 4) docs.delete(docs.keys().next().value as number);
    }
    return p;
  };

  const geometry = (doc: Document, span: ReadAlongSpan): Geometry | null => {
    const para = paragraphsOf(doc).paras[span.para];
    if (!para) return null;
    const range = paragraphRange(para, span.start, span.end);
    if (!range) return null;
    return { para, range, textRanges: paragraphTextRanges(para, span.start, span.end) };
  };

  const lineRects = (g: Geometry) =>
    lineBoxes(g.textRanges.flatMap((r) => Array.from(r.getClientRects())));

  /** Left edge of the margin rule for a line: 14px left of the text column (as the place mark). */
  const ruleX =
    (doc: Document, g: Geometry) =>
    (line: { left: number; right: number; top: number; bottom: number }) => {
      const r = ctx.renderer();
      if (r && !r.scrolled) {
        // Paginated: the column the line is in (the top-level block's fragment there).
        const block = topBlockOf(g.para.nodes[0]!);
        if (block) {
          const frag = Array.from(block.getClientRects()).find(
            (f) => f.left <= line.left + 1 && f.right >= line.right - 1,
          );
          if (frag) {
            const ml = parseFloat(doc.defaultView?.getComputedStyle(block).marginLeft ?? '0') || 0;
            return frag.left - ml - 14;
          }
        }
      }
      return textLeftOf(doc) - 14;
    };

  const removeMark = () => {
    if (drawn) drawn.overlayer.remove(KEY);
    drawn = null;
  };

  /** Draw the current span on the section on screen (if it is that span's section). */
  const draw = (animate: boolean): Geometry | null => {
    const c = ctx.current();
    const i = currentIndex;
    const span = i == null ? undefined : spans[i];
    if (!c?.overlayer || i == null || !span || sections()[i] !== c.index) {
      removeMark();
      return null;
    }
    const g = geometry(c.doc, span);
    if (!g) {
      removeMark();
      return null;
    }
    const overlayer = c.overlayer;
    const svg = overlayer.element;
    const old =
      drawn?.overlayer === overlayer ? svg.querySelector(`[data-carrel-mark="spoken"]`) : null;
    const motion = animate && !reducedMotion();
    if (motion && old && drawn?.index !== i) {
      // Cross-fade: the old tint fades out while the new one fades in (prototype: 200ms).
      const ghost = old.cloneNode(true) as Element;
      ghost.removeAttribute('data-carrel-mark');
      ghost.querySelector('[data-part="rule"]')?.remove();
      svg.append(ghost);
      const a = fade(ghost.querySelector('[data-part="tint"]'), 1, 0);
      if (a) a.onfinish = () => ghost.remove();
      else ghost.remove();
    }
    const source = {
      getClientRects: () => g.textRanges.flatMap((r) => Array.from(r.getClientRects())),
    };
    overlayer.add(KEY, source as unknown as Range, drawSpoken, {
      palette: ctx.palette(),
      ruleX: ruleX(c.doc, g),
    });
    if (motion && drawn?.index !== i) {
      const el = svg.querySelector(`[data-carrel-mark="spoken"]`);
      fade(el?.querySelector('[data-part="tint"]'), 0, 1);
      if (!old) fade(el?.querySelector('[data-part="rule"]'), 0, 1);
    }
    drawn = { overlayer, index: i };
    return g;
  };

  const quiet = () => performance.now() - ctx.lastUserMove() < QUIET_MS;

  /** Scrolled: an anchor a few lines above the span, so it lands ~33% down. Paginated: the span. */
  const anchorFor = (doc: Document, g: Geometry): Range | number => {
    const r = ctx.renderer();
    if (!r || !r.scrolled) return g.range;
    const first = lineRects(g)[0];
    if (!first) return g.range;
    const lh = ctx.lineHeight();
    const lines = Math.max(1, Math.round((r.size * FOLLOW_AT) / lh));
    const y = first.top + (first.bottom - first.top) / 2 - lines * lh;
    if (y <= lh) return 0;
    return caretAt(doc, textLeftOf(doc) + 2, y) ?? g.range;
  };

  const isVisible = (g: Geometry): boolean => {
    const r = ctx.renderer();
    const lines = lineRects(g);
    if (!r || !lines.length) return true;
    if (r.scrolled) {
      const margin = parseFloat(r.getAttribute('margin') ?? '0') || 0;
      const top = lines[0]!.top + margin;
      const bottom = lines[lines.length - 1]!.bottom + margin;
      const tall = bottom - top > r.size * (BAND[1] - BAND[0]);
      const lo = r.start + r.size * BAND[0];
      const hi = r.start + r.size * BAND[1];
      // A span taller than the band is fine once its top is in the band.
      return top >= lo && (tall ? top <= hi : bottom <= hi);
    }
    return onPage(lines, r);
  };

  /** Paginated (horizontal, LTR): the visible page is [start - size, end - size) in iframe x. */
  const onPage = (lines: { left: number }[], r: FoliatePaginator) => {
    const lo = r.start - r.size;
    const hi = r.end - r.size;
    return lines.some((l) => l.left >= lo - 1 && l.left < hi - 1);
  };

  const keepInView = async (g: Geometry, doc: Document) => {
    if (isVisible(g)) return;
    const r = ctx.renderer();
    if (!r) return;
    await ctx.autoMove(() => r.scrollToAnchor(anchorFor(doc, g)));
  };

  /** The word being said `ms` into the audio: how far into the span the voice is, by its letters. */
  const spokenWord = (doc: Document, span: ReadAlongSpan, ms: number): Geometry | null => {
    const para = paragraphsOf(doc).paras[span.para];
    const long = span.endMs - span.startMs;
    if (!para || !(long > 0)) return null;
    const from = Math.max(0, span.start ?? 0);
    const to = Math.min(para.text.length, span.end ?? para.text.length);
    const share = Math.min(1, Math.max(0, (ms - span.startMs) / long));
    let at = Math.min(to - 1, from + Math.floor((to - from) * share));
    while (at > from && !/\s/.test(para.text[at - 1]!)) at--;
    while (at < to - 1 && /\s/.test(para.text[at]!)) at++;
    const range = paragraphRange(para, at, at + 1);
    return range && { para, range, textRanges: paragraphTextRanges(para, at, at + 1) };
  };

  /**
   * A span can go on past the page: move on when the voice does. Only forward, and only from a page that
   * shows some of the span, so a reader who went elsewhere isn't pulled back in the middle of it.
   */
  const followVoice = async (tok: number, ms: number) => {
    const i = currentIndex;
    const span = i == null ? undefined : spans[i];
    const c = ctx.current();
    const r = ctx.renderer();
    if (tok !== token || i == null || !span || !c || !r || quiet()) return;
    if (sections()[i] !== c.index || ms < span.startMs || ms >= span.endMs) return;
    const g = geometry(c.doc, span);
    const word = spokenWord(c.doc, span, ms + LEAD_MS);
    const box = word && lineRects(word)[0];
    if (!g || !box) return;
    const lines = lineRects(g);
    if (r.scrolled) {
      const margin = parseFloat(r.getAttribute('margin') ?? '0') || 0;
      const seen = lines.some(
        (l) => l.top + margin >= r.start - 1 && l.top + margin < r.start + r.size,
      );
      if (!seen || box.bottom + margin <= r.start + r.size * FOLLOW_TO) return;
    } else if (!onPage(lines, r) || box.left < r.end - r.size - 1) return;
    await ctx.autoMove(() => r.scrollToAnchor(anchorFor(c.doc, word)));
  };

  let following = false;

  const step = async (tok: number) => {
    if (tok !== token) return;
    const i = currentIndex;
    const span = i == null ? undefined : spans[i];
    if (i == null || !span) {
      removeMark();
      return;
    }
    const sec = sections()[i] ?? -1;
    if (sec < 0) {
      removeMark();
      return;
    }
    const c = ctx.current();
    if (c?.index === sec) {
      const g = draw(true);
      if (g && !quiet()) await keepInView(g, c.doc);
      return;
    }
    // The span is in another section.
    removeMark();
    if (quiet()) return;
    const r = ctx.renderer();
    if (!r) return;
    await ctx.autoMove(() =>
      r.goTo({
        index: sec,
        anchor: (doc: Document) => {
          const g = geometry(doc, span);
          return g ? anchorFor(doc, g) : 0;
        },
      }),
    );
    if (tok !== token) return;
    draw(true);
  };

  const positionKey = (i: number): [number, number, number] => {
    const s = spans[i]!;
    return [sections()[i] ?? -1, s.para, s.start ?? 0];
  };
  const before = (a: [number, number, number], b: [number, number, number]) =>
    a[0] !== b[0] ? a[0] < b[0] : a[1] !== b[1] ? a[1] < b[1] : a[2] < b[2];

  /** Section + paragraph position of a locator (default: the current place). */
  const resolvePlace = async (
    locator: ReaderLocator | string | null | undefined,
  ): Promise<{ section: number; para: number; offset: number } | null> => {
    const book = ctx.book();
    if (!book) return null;
    const loc: ReaderLocator | string | null = locator ?? ctx.location()?.locator ?? null;
    if (!loc) return null;
    let target: string | { fraction: number } | null = null;
    if (typeof loc === 'string') target = loc;
    else if (loc.cfi) target = loc.cfi;
    else if (loc.href) target = loc.href;
    else if (typeof loc.fraction === 'number') target = { fraction: loc.fraction };
    if (target == null) return null;
    if (typeof loc === 'object' && !loc.cfi && loc.href && Number.isInteger(loc.para)) {
      const section = ctx.sectionIndexOf(loc.href);
      return section < 0 ? null : { section, para: loc.para!, offset: 0 };
    }
    let resolved: ReturnType<FoliateView['resolveNavigation']>;
    if (typeof target === 'string' && !target.startsWith('epubcfi(')) {
      const index = ctx.sectionIndexOf(target);
      if (index < 0) return null;
      const frag = target.split('#')[1];
      resolved = frag
        ? (book.resolveHref(`${book.sections[index]!.id}#${frag}`) ?? { index })
        : { index };
    } else resolved = ctx.host.resolveNavigation(target);
    if (!resolved || resolved.index < 0) return null;
    const section = resolved.index;
    const doc = await docFor(section);
    if (!doc) return { section, para: 0, offset: 0 };
    const index: ParagraphIndex = paragraphsOf(doc);
    let anchor: Range | Element | number | undefined;
    try {
      anchor = resolved.anchor?.(doc);
    } catch {
      anchor = undefined;
    }
    if (anchor == null) return { section, para: 0, offset: 0 };
    if (typeof anchor === 'number') {
      // A fraction through the section: by text length.
      const total = index.paras.reduce((n, p) => n + p.text.length, 0);
      let at = anchor * total;
      for (let i = 0; i < index.paras.length; i++) {
        const len = index.paras[i]!.text.length;
        if (at < len) return { section, para: i, offset: Math.floor(at) };
        at -= len;
      }
      return { section, para: index.paras.length, offset: 0 };
    }
    if ('setStart' in anchor) {
      const pos = positionOf(index, anchor.startContainer, anchor.startOffset);
      return { section, ...pos };
    }
    return { section, ...positionOf(index, anchor, 0) };
  };

  const handle: ReadAlongController = {
    setSpans(next, g) {
      const offset = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
      // Keep every entry so indexes stay the caller's; a malformed one just never matches.
      spans = (Array.isArray(next) ? next : []).map((s) =>
        s && typeof s.href === 'string' && Number.isInteger(s.para) && s.para >= 0
          ? { ...s, start: offset(s.start), end: offset(s.end) }
          : { href: '', para: -1, startMs: 0, endMs: 0 },
      );
      granularity = g === 'paragraph' ? 'paragraph' : 'phrase';
      sectionOf = null;
      currentIndex = null;
      token++;
      removeMark();
    },
    highlight(index) {
      const tok = ++token;
      currentIndex = index != null && spans[index] ? index : null;
      queue = queue
        .then(() => ctx.ready)
        .then(() => step(tok))
        .catch((err: unknown) => console.warn('[reader] read-along', err));
      return queue;
    },
    spokenAt(ms) {
      // One at a time: a page turn takes longer than the time between calls.
      if (following || currentIndex == null) return queue;
      following = true;
      const tok = token;
      queue = queue
        .then(() => followVoice(tok, ms))
        .catch((err: unknown) => console.warn('[reader] read-along', err))
        .finally(() => (following = false));
      return queue;
    },
    async spanAt(locator) {
      await ctx.ready;
      if (!spans.length) return null;
      const place = await resolvePlace(locator);
      if (!place) return null;
      const secs = sections();
      let best: number | null = null;
      for (let i = 0; i < spans.length; i++) {
        const s = spans[i]!;
        const sec = secs[i] ?? -1;
        if (sec < 0) continue;
        const at =
          sec > place.section ||
          (sec === place.section &&
            (s.para > place.para || (s.para === place.para && (s.end ?? Infinity) > place.offset)));
        if (!at) continue;
        if (best == null || before(positionKey(i), positionKey(best))) best = i;
      }
      return best;
    },
    async textOf(index) {
      await ctx.ready;
      const span = spans[index];
      const sec = sections()[index] ?? -1;
      if (!span || sec < 0) return null;
      const doc = await docFor(sec);
      const para = doc ? paragraphsOf(doc).paras[span.para] : undefined;
      if (!para) return null;
      return para.text.slice(span.start ?? 0, span.end ?? para.text.length);
    },
    isOnScreen(index) {
      const c = ctx.current();
      const r = ctx.renderer();
      const span = spans[index];
      if (!c || !r || !span || sections()[index] !== c.index) return false;
      const g = geometry(c.doc, span);
      const lines = g ? lineRects(g) : [];
      if (!lines.length) return false;
      if (!r.scrolled) return onPage(lines, r);
      const margin = parseFloat(r.getAttribute('margin') ?? '0') || 0;
      return (
        lines[lines.length - 1]!.bottom + margin > r.start &&
        lines[0]!.top + margin < r.start + r.size
      );
    },
    clear() {
      spans = [];
      sectionOf = null;
      currentIndex = null;
      token++;
      removeMark();
      docs.clear();
    },
    get active() {
      return spans.length > 0;
    },
    get current() {
      return currentIndex;
    },
    onRelocate() {
      if (currentIndex == null) return;
      const c = ctx.current();
      if (!c?.overlayer) return;
      const want = sections()[currentIndex] === c.index;
      if (want && (drawn?.overlayer !== c.overlayer || drawn.index !== currentIndex)) draw(false);
      else if (!want && drawn) removeMark();
    },
    onClick(doc, sectionIndex, clientX, clientY, target) {
      if (!spans.length) return false;
      const index = paragraphsOf(doc);
      let pos: { para: number; offset: number } | null = null;
      const caret = caretAt(doc, clientX, clientY);
      if (caret) pos = positionOf(index, caret.startContainer, caret.startOffset);
      else if (target && (target as Node).nodeType === Node.ELEMENT_NODE)
        pos = positionOf(index, target as Node, 0);
      if (!pos) return false;
      // The caret can snap to the next paragraph from the space after a paragraph's last line;
      // only count it if the tap is on that paragraph's text box.
      const para = index.paras[pos.para];
      if (!para) return false;
      const box = paragraphRange(para)?.getBoundingClientRect();
      if (box && (clientY < box.top - 4 || clientY > box.bottom + 4)) return false;
      const secs = sections();
      let best = -1;
      let bestDist = Infinity;
      for (let i = 0; i < spans.length; i++) {
        const s = spans[i]!;
        if (secs[i] !== sectionIndex || s.para !== pos.para) continue;
        const a = s.start ?? 0;
        const b = s.end ?? Infinity;
        const dist =
          granularity === 'paragraph'
            ? a
            : pos.offset < a
              ? a - pos.offset
              : pos.offset >= b
                ? pos.offset - b + 1
                : 0;
        if (dist < bestDist) {
          best = i;
          bestDist = dist;
        }
      }
      if (best < 0) return false;
      ctx.onSeek?.({ spanIndex: best });
      return true;
    },
    redraw() {
      if (currentIndex != null) draw(false);
    },
  };
  return handle;
}
