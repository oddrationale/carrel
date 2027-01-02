/** Highlights in a PDF: what is kept of a selection, and drawing them on a page. */
import { highlightColors } from '@carrel/ui-tokens';
import {
  type LineBox,
  type VisibleLines,
  drawHit,
  highlightMark,
  lineBoxes,
  linesInView,
} from '../marks.js';
import { palettes } from '../theme.js';
import type { HighlightArea, ReaderHighlight, ReaderTheme } from '../types.js';
import { PAPER } from './colours.js';

export type PdfHighlight = Extract<ReaderHighlight, { page: number }>;

const AROUND = 50;
/** The most the server takes. */
const MOST_AREAS = 500;

const squash = (s: string) => s.replace(/\s+/g, ' ');

/** One box per line, also when the lines go up or down the page. */
function boxesOf(rects: DOMRect[]): LineBox[] {
  const sum = (side: 'width' | 'height') => rects.reduce((all, r) => all + r[side], 0);
  if (sum('height') <= sum('width')) return lineBoxes(rects);
  const turned = rects.map((r) => new DOMRect(r.y, r.x, r.height, r.width));
  return lineBoxes(turned).map((l) => ({
    left: l.top,
    right: l.bottom,
    top: l.left,
    bottom: l.right,
  }));
}

/** In parts of the page as it is shown, so they hold at any zoom. */
function areaOf(line: LineBox, page: DOMRect): HighlightArea {
  const part = (n: number) => Number(Math.min(1, Math.max(0, n)).toFixed(5));
  const x = part((line.left - page.left) / page.width);
  const y = part((line.top - page.top) / page.height);
  return {
    x,
    y,
    width: part(part((line.right - page.left) / page.width) - x),
    height: part(part((line.bottom - page.top) / page.height) - y),
  };
}

/** The text of a page that has its text layer, with where each piece of it starts. */
function textOn(page: HTMLElement) {
  let all = '';
  const pieces: { node: Text; start: number }[] = [];
  for (const piece of page.querySelectorAll('.text > :is(span, br)')) {
    const node = piece.firstChild;
    if (node instanceof Text) {
      pieces.push({ node, start: all.length });
      all += node.data;
    } else all += '\n';
  }
  return { all, pieces };
}

/** Where a part of that text is: its lines on the screen, and its areas of the page. */
export function partOf(page: HTMLElement, from: number, to: number, { pieces } = textOn(page)) {
  const lines = boxesOf(
    pieces.flatMap(({ node, start }) => {
      const [a, b] = [Math.max(0, from - start), Math.min(node.length, to - start)];
      if (!node.data.slice(a, Math.max(a, b)).trim()) return [];
      const part = document.createRange();
      part.setStart(node, a);
      part.setEnd(node, b);
      return [...part.getClientRects()];
    }),
  );
  const box = page.getBoundingClientRect();
  const areas = lines.map((l) => areaOf(l, box)).filter((a) => a.width > 0 && a.height > 0);
  return { lines, areas: areas.slice(0, MOST_AREAS) };
}

export interface SelectedOnPage {
  page: number;
  areas: HighlightArea[];
  text: string;
  before: string;
  after: string;
  at: VisibleLines | undefined;
}

/**
 * What is selected, on the first page that has any of it: a highlight is on one page. Null if there is no text
 * in it.
 */
export function selectedIn(view: HTMLElement): SelectedOnPage | null {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  for (const page of view.querySelectorAll<HTMLElement>('.page')) {
    if (!range.intersectsNode(page)) continue;
    const text = textOn(page);
    const { all } = text;
    let from = -1;
    let to = 0;
    for (const { node, start } of text.pieces) {
      const a = node === range.startContainer ? range.startOffset : 0;
      const b = node === range.endContainer ? range.endOffset : node.length;
      if (!range.intersectsNode(node) || !node.data.slice(a, b).trim()) continue;
      if (from < 0) from = start + a;
      to = start + b;
    }
    if (from < 0) continue;
    const { lines, areas } = partOf(page, from, to, text);
    if (!areas.length) continue;
    return {
      page: Number(page.dataset.page),
      areas,
      text: squash(all.slice(from, to)).trim().slice(0, 5000),
      before: squash(all.slice(0, from)).slice(-AROUND),
      after: squash(all.slice(to)).slice(0, AROUND),
      at: linesInView(lines, view.getBoundingClientRect()),
    };
  }
  return null;
}

/** Tells what is selected in `view` once they have chosen it, and null when it is gone. */
export function watchSelection(
  view: HTMLElement,
  signal: AbortSignal,
  tell: (selected: SelectedOnPage | null) => void,
) {
  let told = false;
  /** A mouse button is down: they are still selecting. */
  let dragging = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = () => {
    if (dragging || signal.aborted) return;
    const selected = selectedIn(view);
    if (selected || told) tell(selected);
    told = !!selected;
  };
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(look, 200);
  };
  document.addEventListener('selectionchange', soon, { signal });
  view.addEventListener('pointerdown', (e) => (dragging = e.pointerType === 'mouse'), { signal });
  addEventListener(
    'pointerup',
    () => {
      if (dragging) soon();
      dragging = false;
    },
    { signal },
  );
  /** The pages have moved, and what is selected with them. */
  return { moved: () => told && soon() };
}

/**
 * The highlights of one page and over them the search hit, in its colours. `look`: those of its paper, which in the dark
 * can be a light scan.
 */
export function drawOnPage(
  highlights: PdfHighlight[],
  hit: HighlightArea[],
  { width, height }: { width: number; height: number },
  look: ReaderTheme,
): SVGSVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('class', 'highlights');
  el.setAttribute('aria-hidden', 'true');
  const palette = { ...palettes[look], bg: PAPER[look] };
  const boxOf = (a: HighlightArea) =>
    new DOMRect(a.x * width, a.y * height, a.width * width, a.height * height);
  for (const { id, areas, color, note } of highlights) {
    const seen = highlightColors[color]?.[look];
    if (!seen) continue;
    const lines = areas.map(boxOf);
    // (Beside the text there may be more text. The edge of a page is nearly always empty.)
    const signX = () => width - 22;
    el.append(highlightMark(lines, { id, color: seen, palette, ...(note && { signX }) }));
  }
  if (hit.length) {
    const mark = drawHit(hit.map(boxOf), { palette });
    mark.setAttribute('class', 'hit');
    el.append(mark);
  }
  return el;
}
