import type { Palette } from './theme.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const svg = <K extends keyof SVGElementTagNameMap>(tag: K) => document.createElementNS(SVG_NS, tag);

const usable = (rects: DOMRectList | DOMRect[]) =>
  Array.from(rects).filter((r) => r.width > 0.5 && r.height > 0.5);

/** Search hit: tonal fill + 2px accent underline (prototype `.page mark.hit`). */
export function drawHit(
  rects: DOMRectList | DOMRect[],
  options?: Record<string, unknown>,
): SVGElement {
  const p = options?.palette as Palette;
  const g = svg('g');
  const fill = svg('g');
  fill.setAttribute('fill', p.tonal);
  fill.style.mixBlendMode = p.blend;
  const line = svg('g');
  line.setAttribute('fill', p.accent);
  for (const r of usable(rects)) {
    const bg = svg('rect');
    bg.setAttribute('x', String(r.left - 2));
    bg.setAttribute('y', String(r.top - 1));
    bg.setAttribute('width', String(r.width + 4));
    bg.setAttribute('height', String(r.height + 2));
    bg.setAttribute('rx', '3');
    fill.append(bg);
    const u = svg('rect');
    u.setAttribute('x', String(r.left));
    u.setAttribute('y', String(r.bottom - 2));
    u.setAttribute('width', String(r.width));
    u.setAttribute('height', '2');
    u.setAttribute('rx', '1');
    line.append(u);
  }
  g.append(fill, line);
  return g;
}

/**
 * Saved-place mark: a 3px accent rule in the left margin, spanning the lines of the
 * last-read sentence (prototype `.ra-rule` / `data-place`).
 */
export function drawPlace(rects: DOMRectList, options?: Record<string, unknown>): SVGElement {
  const p = options?.palette as Palette;
  const all = usable(rects);
  const g = svg('g');
  if (!all.length) return g;
  // Paginated: a sentence can run on to the next column; mark the lines in the one it starts in.
  const columnOf = options?.columnOf as ((r: DOMRect) => { left: number; index: number }) | null;
  const column = columnOf?.(all[0]!);
  const list = column ? all.filter((r) => columnOf!(r).index === column.index) : all;
  const textLeft = column ? column.left : (options?.textLeft as number);
  const top = Math.min(...list.map((r) => r.top));
  const bottom = Math.max(...list.map((r) => r.bottom));
  const line = (options?.lineHeight as number) ?? 28;
  // Expand to whole line boxes (text rects are shorter than the 28px line).
  const pad = Math.max(0, (line - (list[0]?.height ?? line)) / 2);
  const rule = svg('rect');
  rule.setAttribute('x', String(textLeft - 14));
  rule.setAttribute('y', String(top - pad + 2));
  rule.setAttribute('width', '3');
  rule.setAttribute('height', String(Math.max(8, bottom - top + pad * 2 - 4)));
  rule.setAttribute('rx', '1.5');
  rule.setAttribute('fill', p.accent);
  g.append(rule);
  return g;
}

const BLOCKS = 'p, li, blockquote, dd, dt, h1, h2, h3, h4, h5, h6, div, td, figcaption';

/** Text nodes of an element, in order. */
function textNodes(root: Node): Text[] {
  const out: Text[] = [];
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
  return out;
}

/** The sentence around a point (falls back to the whole block). */
export function sentenceRangeAt(point: Range): Range | null {
  const doc = point.startContainer.ownerDocument;
  if (!doc) return null;
  const startEl =
    point.startContainer.nodeType === Node.ELEMENT_NODE
      ? ((point.startContainer as Element).childNodes[point.startOffset] ?? point.startContainer)
      : point.startContainer;
  const el = startEl.nodeType === Node.ELEMENT_NODE ? (startEl as Element) : startEl.parentElement;
  const block = el?.closest(BLOCKS);
  if (!block) return null;
  const nodes = textNodes(block);
  if (!nodes.length) return null;
  const text = nodes.map((n) => n.data).join('');
  // Offset of the point within the block's text.
  let offset = 0;
  const pointNode = point.startContainer;
  if (pointNode.nodeType === Node.TEXT_NODE) {
    for (const n of nodes) {
      if (n === pointNode) {
        offset += point.startOffset;
        break;
      }
      offset += n.data.length;
    }
  } else {
    // Element boundary: count text before the first text node inside/after it.
    const pre = doc.createRange();
    pre.setStart(block, 0);
    pre.setEnd(point.startContainer, point.startOffset);
    offset = pre.toString().length;
  }
  let from = 0;
  let to = text.length;
  const Seg = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Seg) {
    const lang = doc.documentElement.lang || 'en';
    let seg: Intl.Segmenter;
    try {
      seg = new Seg(lang, { granularity: 'sentence' });
    } catch {
      seg = new Seg('en', { granularity: 'sentence' });
    }
    // Source line breaks are not sentence breaks (UAX #29 treats LF as a paragraph separator);
    // replace them one-for-one so offsets stay valid.
    for (const s of seg.segment(text.replace(/[\n\r\u2028\u2029\t]/g, ' '))) {
      if (offset >= s.index && offset < s.index + s.segment.length) {
        from = s.index;
        to = s.index + s.segment.trimEnd().length;
        break;
      }
    }
  }
  // Skip leading whitespace so the first rect is on the right line.
  while (from < to && /\s/.test(text[from] ?? '')) from++;
  const locate = (pos: number, end: boolean): [Text, number] => {
    let acc = 0;
    for (const n of nodes) {
      const len = n.data.length;
      if (pos < acc + len || (end && pos === acc + len)) return [n, pos - acc];
      acc += len;
    }
    const last = nodes[nodes.length - 1]!;
    return [last, last.data.length];
  };
  const range = doc.createRange();
  const [sn, so] = locate(from, false);
  const [en, eo] = locate(to, true);
  range.setStart(sn, so);
  range.setEnd(en, eo);
  return range;
}

/** Left edge of the text column in the section document (iframe coordinates). */
export function textLeftOf(doc: Document): number {
  const body = doc.body;
  const cs = doc.defaultView?.getComputedStyle(body);
  const r = body.getBoundingClientRect();
  return r.left + parseFloat(cs?.paddingLeft ?? '0');
}

export interface LineBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Text rects (in document order) merged into one box per line. A Range's rects come one per text
 * node per line, so neighbours on the same line are joined to avoid seams.
 */
export function lineBoxes(rects: DOMRectList | DOMRect[]): LineBox[] {
  const out: LineBox[] = [];
  for (const r of usable(rects)) {
    const last = out[out.length - 1];
    const mid = (r.top + r.bottom) / 2;
    if (
      last &&
      mid > last.top &&
      mid < last.bottom &&
      r.left < last.right + r.height * 2 &&
      r.right > last.left - r.height * 2
    ) {
      last.left = Math.min(last.left, r.left);
      last.right = Math.max(last.right, r.right);
      last.top = Math.min(last.top, r.top);
      last.bottom = Math.max(last.bottom, r.bottom);
    } else out.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  }
  return out;
}

/**
 * Read-along: the calm `spoken` tint over the spoken text (prototype `.spoken.now`: background plus
 * a 2px spread, 3px corners, per line) and a 3px accent rule in the left margin beside its lines
 * (prototype `.ra-rule`). In paginated layout a span that runs into the next column gets a rule
 * per column. Options: `palette`, `ruleX(line) → x` (left edge of the rule for a column).
 */
export function drawSpoken(
  rects: DOMRectList | DOMRect[],
  options?: Record<string, unknown>,
): SVGElement {
  const p = options?.palette as Palette;
  const ruleX = options?.ruleX as ((line: LineBox) => number) | undefined;
  const lines = lineBoxes(rects);
  const g = svg('g');
  g.setAttribute('data-carrel-mark', 'spoken');
  if (!lines.length) return g;
  const tint = svg('g');
  tint.setAttribute('data-part', 'tint');
  tint.setAttribute('fill', p.spoken);
  tint.style.mixBlendMode = p.blend;
  for (const l of lines) {
    const bg = svg('rect');
    bg.setAttribute('x', String(l.left - 2));
    bg.setAttribute('y', String(l.top - 2));
    bg.setAttribute('width', String(l.right - l.left + 4));
    bg.setAttribute('height', String(l.bottom - l.top + 4));
    bg.setAttribute('rx', '3');
    tint.append(bg);
  }
  // Columns: a new column starts when the next line is not below the previous one.
  const columns: LineBox[][] = [];
  for (const l of lines) {
    const col = columns[columns.length - 1];
    const prev = col?.[col.length - 1];
    if (col && prev && l.top >= prev.top + 1) col.push(l);
    else columns.push([l]);
  }
  const rule = svg('g');
  rule.setAttribute('data-part', 'rule');
  rule.setAttribute('fill', p.accent);
  for (const col of columns) {
    const first = col[0]!;
    const top = Math.min(...col.map((l) => l.top));
    const bottom = Math.max(...col.map((l) => l.bottom));
    const r = svg('rect');
    r.setAttribute('x', String(ruleX ? ruleX(first) : first.left - 14));
    r.setAttribute('y', String(top + 2));
    r.setAttribute('width', '3');
    r.setAttribute('height', String(Math.max(8, bottom - top - 4)));
    r.setAttribute('rx', '1.5');
    rule.append(r);
  }
  g.append(tint, rule);
  return g;
}

/** The fill that comes out as `seen` on the paper, once the overlay on top of the text has blended with it. */
function blended(seen: string, { bg, blend }: Palette): string {
  const parts = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const paper = parts(bg);
  const fill = parts(seen).map((c, i) =>
    blend === 'multiply' ? c / paper[i]! : 1 - (1 - c) / (1 - paper[i]!),
  );
  return `rgb(${fill.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255)).join(' ')})`;
}

/** Where lines can be seen, 0..1 across the reader: only those that are on the screen count. */
export interface VisibleLines {
  top: number;
  bottom: number;
  right: number;
}

/** `lines` and `view` in pixels of the window. */
export function linesInView(lines: LineBox[], view: DOMRect): VisibleLines | undefined {
  const seen = lines.filter(
    (l) => l.right > view.left && l.left < view.right && l.bottom > view.top && l.top < view.bottom,
  );
  const last = seen.at(-1);
  return (
    last && {
      top: Math.max(0, (seen[0]!.top - view.top) / view.height),
      bottom: Math.min(1, (last.bottom - view.top) / view.height),
      right: (last.right - view.left) / view.width,
    }
  );
}

/** The highlight on top at a point in the window, of those drawn in `root`. */
export function highlightAt(root: Element | undefined, x: number, y: number): string | null {
  const hit = Array.from(root?.querySelectorAll('[data-highlight]') ?? []).findLast((g) =>
    Array.from(g.querySelectorAll('rect')).some((r) => {
      const b = r.getBoundingClientRect();
      return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
    }),
  );
  return hit?.getAttribute('data-highlight') ?? null;
}

export interface HighlightStyle {
  id: string;
  /** As seen on the page */
  color: string;
  palette: Palette;
  /** With a note: where its sign goes, beside this line */
  signX?: (line: LineBox) => number;
}

/** A highlight: its colour behind the text, line by line, and with a note a small sign in the margin. */
export function highlightMark(
  lines: LineBox[],
  { id, color, palette: p, signX }: HighlightStyle,
): SVGElement {
  const g = svg('g');
  g.setAttribute('data-highlight', id);
  const box = (x: number, y: number, width: number, height: number) => {
    const r = svg('rect');
    for (const [k, v] of Object.entries({ x, y, width, height })) r.setAttribute(k, String(v));
    return r;
  };
  const tint = svg('g');
  tint.setAttribute('fill', blended(color, p));
  tint.style.mixBlendMode = p.blend;
  for (const l of lines) {
    const r = box(l.left, l.top, l.right - l.left, l.bottom - l.top);
    r.setAttribute('rx', '3');
    tint.append(r);
  }
  g.append(tint);
  const first = lines[0];
  if (signX && first) {
    const sign = svg('g');
    sign.setAttribute('data-part', 'note');
    sign.setAttribute(
      'transform',
      `translate(${signX(first)} ${(first.top + first.bottom) / 2 - 8}) scale(${16 / 24})`,
    );
    sign.setAttribute('fill', 'none');
    sign.setAttribute('stroke', p.muted);
    sign.setAttribute('stroke-width', '1.8');
    sign.setAttribute('stroke-linejoin', 'round');
    const path = svg('path');
    path.setAttribute(
      'd',
      'M5 4h14a1 1 0 0 1 1 1v10l-5 5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM15 20v-5h5M8 9h8',
    );
    // (Not drawn: a tap needn't be that exact.)
    const around = box(-3, -6, 30, 36);
    around.setAttribute('stroke', 'none');
    sign.append(path, around);
    g.append(sign);
  }
  return g;
}

/** The same for the overlay of an EPUB, a little higher than the letters. Its options are a `HighlightStyle`. */
export const drawHighlight = (
  rects: DOMRectList | DOMRect[],
  options?: Record<string, unknown>,
): SVGElement =>
  highlightMark(
    lineBoxes(rects).map((l) => ({ ...l, top: l.top - 2, bottom: l.bottom + 2 })),
    options as unknown as HighlightStyle,
  );
