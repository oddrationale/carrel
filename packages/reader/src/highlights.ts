/** Highlights: what is kept of a selection, and drawing them on the section on screen. */
import { highlightColors } from '@carrel/ui-tokens';
import type { FoliateContent, FoliateOverlayer } from '../vendor/foliate-js/view.js';
import { type LineBox, drawHighlight } from './marks.js';
import { paragraphRange, paragraphTextRanges, paragraphsOf, positionOf } from './paragraphs.js';
import type { Palette } from './theme.js';
import type { ReaderHighlight } from './types.js';

const AROUND = 50;

/** The text in a range, without the boxes of the elements around it that the range itself would add. */
export function textRangesIn(doc: Document, range: Range): Range[] {
  const index = paragraphsOf(doc);
  const from = positionOf(index, range.startContainer, range.startOffset);
  const to = positionOf(index, range.endContainer, range.endOffset);
  return index.paras
    .slice(from.para, to.para + 1)
    .flatMap((p, i) =>
      paragraphTextRanges(
        p,
        i === 0 ? from.offset : 0,
        from.para + i === to.para ? to.offset : undefined,
      ),
    );
}

/**
 * The text of a selection as the server has it (spaces collapsed, one between paragraphs), and a range from its
 * first letter to its last: a selection can end in the paragraph after it. `through`: 0..1, how far into the
 * section it starts. Null if there is no text in it.
 */
export function selectedText(doc: Document, selection: Range) {
  const index = paragraphsOf(doc);
  const starts: number[] = [];
  let all = '';
  for (const p of index.paras) {
    starts.push(all.length);
    all += `${p.text} `;
  }
  const at = (node: Node, offset: number) => {
    const { para, offset: into } = positionOf(index, node, offset);
    return (starts[para] ?? all.length) + into;
  };
  let from = at(selection.startContainer, selection.startOffset);
  let to = at(selection.endContainer, selection.endOffset);
  while (from < to && all[from] === ' ') from++;
  while (from < to && all[to - 1] === ' ') to--;
  if (from >= to) return null;
  const letter = (i: number) => {
    const para = starts.findLastIndex((s) => s <= i);
    const into = i - starts[para]!;
    return paragraphRange(index.paras[para]!, into, into + 1)!;
  };
  const range = letter(from);
  const last = letter(to - 1);
  range.setEnd(last.endContainer, last.endOffset);
  return {
    range,
    text: all.slice(from, to),
    before: all.slice(Math.max(0, from - AROUND), from),
    after: all.slice(to, to + AROUND),
    through: from / all.length,
  };
}

export function createHighlights(ctx: {
  current(): FoliateContent | undefined;
  palette(): Palette;
  theme(): 'light' | 'sepia' | 'dark';
  /** Its range, if it is in the section on screen. */
  rangeOf(cfi: string): Range | null;
  /** Where the sign for a note goes, beside this line. */
  signX: (line: LineBox) => number;
}) {
  let highlights: ReaderHighlight[] = [];
  let keys: string[] = [];
  let drawnOn: FoliateOverlayer | undefined;

  const draw = () => {
    const c = ctx.current();
    if (!c?.overlayer) return;
    drawnOn = c.overlayer;
    for (const key of keys) drawnOn.remove(key);
    keys = [];
    for (const { id, cfi, color, note } of highlights) {
      const range = ctx.rangeOf(cfi);
      const seen = highlightColors[color]?.[ctx.theme()];
      if (!range || !seen) continue;
      const ranges = textRangesIn(c.doc, range);
      const source = {
        getClientRects: () => ranges.flatMap((r) => Array.from(r.getClientRects())),
      };
      const key = `carrel-highlight:${id}`;
      drawnOn.add(key, source as unknown as Range, drawHighlight, {
        id,
        color: seen,
        palette: ctx.palette(),
        ...(note && { signX: ctx.signX }),
      });
      keys.push(key);
    }
  };

  return {
    set(next: ReaderHighlight[]) {
      highlights = next;
      draw();
    },
    /** Theme, type size or flow changed. */
    draw,
    /** After any relocate: another section may have come into view. */
    onRelocate() {
      if (ctx.current()?.overlayer !== drawnOn) draw();
    },
    /** The one on top at a point in the window, if any. */
    at(x: number, y: number): string | null {
      const all = drawnOn?.element.querySelectorAll('[data-highlight]') ?? [];
      const hit = Array.from(all).findLast((g) =>
        Array.from(g.querySelectorAll('rect')).some((r) => {
          const b = r.getBoundingClientRect();
          return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;
        }),
      );
      return hit?.getAttribute('data-highlight') ?? null;
    },
  };
}
