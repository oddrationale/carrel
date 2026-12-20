/**
 * Paragraphs of a section document, counted exactly as the server counts them for
 * `text_segments` (`extractParagraphs` in apps/server/src/worker/epub.ts), so a read-along span
 * `{ href, para, start, end }` from the server lands on the same text here.
 *
 * The server's rules, mirrored one for one:
 * - A paragraph is a run of text between block boundaries. The start and the end of every BLOCK
 *   element (below, including `br` and `hr`) is a boundary, at any depth.
 * - Text inside SKIP elements (`script`, `style`, `head`, `title`, `svg`, `math`) is ignored, but
 *   block boundaries inside them still count.
 * - Each paragraph's text has every run of `\s` (JS regex: includes NBSP, hair spaces, line
 *   breaks) collapsed to one space and is trimmed. Paragraphs that come out empty are not counted.
 * - Comments and CDATA sections are not text (htmlparser2 in HTML mode reads CDATA as a comment).
 * - Character offsets are UTF-16 code units into that normalised text (JS string indices).
 *
 * Carrel's own UI inside the section (`[data-carrel-ui]`, the "Continue reading" control) is skipped.
 */

const BLOCK = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'blockquote',
  'pre',
  'dd',
  'dt',
  'td',
  'th',
  'figcaption',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'aside',
  'tr',
  'br',
  'hr',
  'table',
  'ul',
  'ol',
  'dl',
  'body',
  'caption',
]);
const SKIP = new Set(['script', 'style', 'head', 'title', 'svg', 'math']);
const WS = /\s/;

export interface Paragraph {
  /** Normalised text: identical to the server's segment text for this paragraph. */
  text: string;
  /** The text nodes the paragraph is made of, in order. */
  nodes: Text[];
  /** Start of each node in the raw (unnormalised) concatenation of `nodes`. */
  starts: number[];
  /** For each character of `text`, its index in the raw concatenation. */
  map: number[];
}

export interface ParagraphIndex {
  paras: Paragraph[];
  /** Text node → [paragraph index, node index within the paragraph]. */
  byNode: Map<Text, [number, number]>;
}

const cache = new WeakMap<Document, ParagraphIndex>();

const nameOf = (el: Element) => (el.localName || el.nodeName).toLowerCase().replace(/^.*:/, '');

/** The paragraphs of a section document (cached per document). */
export function paragraphsOf(doc: Document): ParagraphIndex {
  const hit = cache.get(doc);
  if (hit) return hit;
  const paras: Paragraph[] = [];
  const byNode = new Map<Text, [number, number]>();
  let nodes: Text[] = [];
  let skip = 0;

  const flush = () => {
    if (!nodes.length) return;
    const starts: number[] = [];
    let raw = '';
    for (const n of nodes) {
      starts.push(raw.length);
      raw += n.data;
    }
    // buf.replace(/\s+/g, ' ').trim(), keeping a map back to raw positions.
    let text = '';
    const map: number[] = [];
    let pendingSpace = -1;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i]!;
      if (WS.test(ch)) {
        if (pendingSpace < 0) pendingSpace = i;
        continue;
      }
      if (pendingSpace >= 0 && text) {
        text += ' ';
        map.push(pendingSpace);
      }
      pendingSpace = -1;
      text += ch;
      map.push(i);
    }
    if (text) {
      const index = paras.length;
      nodes.forEach((n, i) => byNode.set(n, [index, i]));
      paras.push({ text, nodes, starts, map });
    }
    nodes = [];
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!skip) nodes.push(node as Text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_NODE) return;
    if (node.nodeType === Node.DOCUMENT_NODE) {
      for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
      return;
    }
    const el = node as Element;
    if (el.hasAttribute('data-carrel-ui')) return;
    const name = nameOf(el);
    const isSkip = SKIP.has(name);
    const isBlock = BLOCK.has(name);
    if (isSkip) skip++;
    if (isBlock) flush();
    for (let c = el.firstChild; c; c = c.nextSibling) walk(c);
    if (isSkip) skip = Math.max(0, skip - 1);
    if (isBlock) flush();
  };
  walk(doc);
  flush();
  const index = { paras, byNode };
  cache.set(doc, index);
  return index;
}

/** Raw position → [text node, offset]. `end` prefers the end of a node over the start of the next. */
function domPoint(p: Paragraph, raw: number, end: boolean): [Text, number] {
  let lo = 0;
  let hi = p.nodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (p.starts[mid]! < raw || (!end && p.starts[mid] === raw)) lo = mid;
    else hi = mid - 1;
  }
  const node = p.nodes[lo]!;
  return [node, Math.min(node.data.length, raw - p.starts[lo]!)];
}

/** Clamp `[start, end)` (normalised offsets; absent = whole paragraph) to the paragraph. */
function clampSpan(p: Paragraph, start?: number, end?: number): [number, number] | null {
  const len = p.text.length;
  const s = Math.max(0, Math.min(len, Math.floor(start ?? 0)));
  const e = Math.max(s, Math.min(len, Math.ceil(end ?? len)));
  return e > s ? [s, e] : null;
}

/** A DOM Range over `[start, end)` of a paragraph's normalised text. */
export function paragraphRange(p: Paragraph, start?: number, end?: number): Range | null {
  const span = clampSpan(p, start, end);
  if (!span) return null;
  const doc = p.nodes[0]!.ownerDocument;
  const [sn, so] = domPoint(p, p.map[span[0]]!, false);
  const [en, eo] = domPoint(p, p.map[span[1] - 1]! + 1, true);
  const range = doc.createRange();
  range.setStart(sn, so);
  range.setEnd(en, eo);
  return range;
}

/**
 * One Range per text node covered by `[start, end)`. Their client rects are the text's own line
 * boxes, without the boxes of inline elements or images that a single Range would add.
 */
export function paragraphTextRanges(p: Paragraph, start?: number, end?: number): Range[] {
  const span = clampSpan(p, start, end);
  if (!span) return [];
  const doc = p.nodes[0]!.ownerDocument;
  const rawStart = p.map[span[0]]!;
  const rawEnd = p.map[span[1] - 1]! + 1;
  const out: Range[] = [];
  p.nodes.forEach((n, i) => {
    const a = Math.max(rawStart, p.starts[i]!);
    const b = Math.min(rawEnd, p.starts[i]! + n.data.length);
    if (b <= a) return;
    const r = doc.createRange();
    r.setStart(n, a - p.starts[i]!);
    r.setEnd(n, b - p.starts[i]!);
    out.push(r);
  });
  return out;
}

/** Normalised offset in `p` of a raw position (the first character at or after it). */
function normOffset(p: Paragraph, raw: number): number {
  let lo = 0;
  let hi = p.map.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (p.map[mid]! < raw) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface TextPosition {
  /** Paragraph index (may be `paras.length` when the point is after the last paragraph). */
  para: number;
  /** Normalised character offset in that paragraph. */
  offset: number;
}

/** Where a DOM point falls in the paragraph text: the paragraph containing it, or the next one. */
export function positionOf(index: ParagraphIndex, node: Node, offset: number): TextPosition {
  const { paras, byNode } = index;
  if (node.nodeType === Node.TEXT_NODE) {
    const at = byNode.get(node as Text);
    if (at) {
      const p = paras[at[0]]!;
      return { para: at[0], offset: normOffset(p, p.starts[at[1]]! + offset) };
    }
  }
  // An element boundary, or text outside any paragraph: the first paragraph text at or after it.
  const doc = node.ownerDocument ?? (node as Document);
  const probe = doc.createRange();
  try {
    probe.setStart(node, offset);
  } catch {
    return { para: 0, offset: 0 };
  }
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i]!;
    const last = p.nodes[p.nodes.length - 1]!;
    // Is the point before the end of this paragraph?
    if (probe.comparePoint(last, last.data.length) >= 0) {
      // The first of its text nodes that starts at or after the point.
      const j = p.nodes.findIndex((n) => probe.comparePoint(n, 0) >= 0);
      return { para: i, offset: j <= 0 ? 0 : normOffset(p, p.starts[j]!) };
    }
  }
  return { para: paras.length, offset: 0 };
}

/** The top-level block holding `node`: its ancestor whose parent is `<body>`. */
export function topBlockOf(node: Node): Element | null {
  const body = node.ownerDocument?.body;
  let el: Element | null =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  while (el && el.parentElement && el.parentElement !== body) el = el.parentElement;
  return el && el.parentElement === body ? el : null;
}
