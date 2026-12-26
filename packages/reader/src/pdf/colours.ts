import type { ReaderTheme } from '../types.js';
import type { PdfPictures } from './types.js';

/** The paper of the pages, a little apart from what is around them. */
export const PAPER: Record<ReaderTheme, string> = {
  light: '#ffffff',
  sepia: '#f9f2e1',
  dark: '#1b1b1f',
};
/** What white becomes, for text on dark paper: not quite white. */
const DARK_INK = '#e2e2df';
/** Pictures and scanned pages in the dark: as they are, with less light. */
const DIMMED = '#bdbdb8';
/** Pictures over this much of a page: it is a scan. */
const SCAN = 0.6;

/**
 * Three corners of a picture (top left, bottom left, top right) as x and y in parts of the page, one picture
 * after the other. This is how PDF.js records them.
 */
export type PictureCorners = ArrayLike<number>;

const makeCanvas = (width: number, height: number) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/** Safari keeps the memory of a canvas until long after it is gone. */
export const freeCanvas = (canvas: HTMLCanvasElement | null | undefined) => {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
  canvas.remove();
};

const fill = (ctx: CanvasRenderingContext2D, how: GlobalCompositeOperation, colour: string) => {
  ctx.globalCompositeOperation = how;
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
};

/** The part of the page that pictures cover, 0..1 (counting twice where they lie over each other). */
export function pictureShare(corners: PictureCorners): number {
  let share = 0;
  for (let i = 0; i + 5 < corners.length; i += 6) {
    const [x, y, x1, y1, x2, y2] = [0, 1, 2, 3, 4, 5].map((n) => corners[i + n]!) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    share += Math.abs((x1 - x) * (y2 - y) - (y1 - y) * (x2 - x));
  }
  return Math.min(1, share);
}

/** A scanned page that keeps its light paper in the dark. */
export const isKeptScan = (pictures: PdfPictures, corners: PictureCorners | null) =>
  pictures === 'keep' && !!corners && pictureShare(corners) > SCAN;

/**
 * Gives a drawn page the colours of the theme, and returns the canvas to show (`page` itself is used up).
 * `part` is where the canvas is on the page, when it shows only a part of it.
 */
export function recolour(
  page: HTMLCanvasElement,
  theme: ReaderTheme,
  pictures: PdfPictures,
  corners: PictureCorners | null,
  part = { x: 0, y: 0, width: 1, height: 1 },
): HTMLCanvasElement {
  const { width, height } = page;
  if (theme === 'light' || !width || !height) return page;
  const ctx = page.getContext('2d', { alpha: false })!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (theme === 'sepia') {
    // As if it were printed on this paper.
    fill(ctx, 'multiply', PAPER.sepia);
    return page;
  }
  const keep = pictures === 'keep' ? corners : null;
  if (isKeptScan(pictures, corners)) {
    fill(ctx, 'multiply', DIMMED);
    return page;
  }

  // Light becomes dark and dark becomes light, while red stays red and blue stays blue.
  const turned = makeCanvas(width, height);
  const t = turned.getContext('2d', { alpha: false })!;
  t.drawImage(page, 0, 0);
  fill(t, 'difference', '#ffffff');
  const out = makeCanvas(width, height);
  const o = out.getContext('2d', { alpha: false })!;
  o.drawImage(page, 0, 0);
  o.globalCompositeOperation = 'luminosity';
  o.drawImage(turned, 0, 0);
  freeCanvas(turned);
  fill(o, 'multiply', DARK_INK);
  fill(o, 'lighten', PAPER.dark);

  if (keep?.length) {
    fill(ctx, 'multiply', DIMMED);
    const X = (x: number) => ((x - part.x) / part.width) * width;
    const Y = (y: number) => ((y - part.y) / part.height) * height;
    // The outermost pixels are half picture and half paper, and light when the picture is dark: paper goes there.
    const outline = (more: number) => {
      o.beginPath();
      for (let i = 0; i + 5 < keep.length; i += 6) {
        const [x, y, x1, y1, x2, y2] = [0, 1, 2, 3, 4, 5].map((n) => keep[i + n]!) as [
          number,
          number,
          number,
          number,
          number,
          number,
        ];
        if (Math.abs(x1 - x) < 1e-4 && Math.abs(y2 - y) < 1e-4) {
          const left = Math.ceil(X(Math.min(x, x2))) - more;
          const top = Math.ceil(Y(Math.min(y, y1))) - more;
          const right = Math.floor(X(Math.max(x, x2))) + more;
          const bottom = Math.floor(Y(Math.max(y, y1))) + more;
          if (right > left && bottom > top) o.rect(left, top, right - left, bottom - top);
          continue;
        }
        o.moveTo(X(x), Y(y));
        o.lineTo(X(x1), Y(y1));
        o.lineTo(X(x1 + x2 - x), Y(y1 + y2 - y));
        o.lineTo(X(x2), Y(y2));
        o.closePath();
      }
    };
    o.globalCompositeOperation = 'source-over';
    o.fillStyle = PAPER.dark;
    outline(2);
    o.fill();
    o.save();
    outline(0);
    o.clip();
    o.drawImage(page, 0, 0);
    o.restore();
  }
  freeCanvas(page);
  return out;
}
