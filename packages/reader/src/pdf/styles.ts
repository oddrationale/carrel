import type { ReaderTheme } from '../types.js';
import { palettes } from '../theme.js';
import { PAPER } from './colours.js';

const SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

const colours = (theme: ReaderTheme) => {
  const p = palettes[theme];
  return `background: ${p.bg}; color-scheme: ${p.scheme};
  --pdf-paper: ${PAPER[theme]}; --pdf-muted: ${p.muted}; --pdf-accent: ${p.accent}; --pdf-bg: ${p.bg};`;
};

/** The text layer's rules are the ones of PDF.js (web/pdf_viewer.css) that a page of text needs. */
export const pdfCss = `
.carrel-pdf {
  position: absolute; inset: 0; overflow: auto; overscroll-behavior: contain; outline: none;
  overflow-anchor: none; touch-action: pan-x pan-y; -webkit-tap-highlight-color: transparent;
  font: 400 14px/20px ${SANS};
}
.carrel-pdf:focus-visible { box-shadow: inset 0 0 0 2px var(--pdf-accent); }
.carrel-pdf[data-theme='light'] { ${colours('light')} }
.carrel-pdf[data-theme='sepia'] { ${colours('sepia')} }
.carrel-pdf[data-theme='dark'] { ${colours('dark')} }
.carrel-pdf .pages { position: relative; overflow: clip; transform-origin: 0 0; }
.carrel-pdf .page {
  position: absolute; overflow: clip; background: var(--pdf-paper); color: var(--pdf-muted);
  box-shadow: 0 0 0 1px rgb(0 0 0 / 0.08);
}
.carrel-pdf .page > canvas { position: absolute; display: block; pointer-events: none; }
.carrel-pdf .page > .highlights { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.carrel-pdf .page > .note {
  position: absolute; inset: 0; display: grid; place-items: center; padding: 24px;
  text-align: center; font-size: 14px; user-select: none; -webkit-user-select: none;
}
/* At the lower edge of what is on screen of the page, wherever the picture is on it. */
.carrel-pdf .page > .left-out {
  position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: flex-end;
  pointer-events: none; z-index: 3;
}
.carrel-pdf .left-out p {
  position: sticky; left: 16px; bottom: 16px; box-sizing: border-box; width: fit-content; max-width: min(360px, 100% - 32px);
  margin: 16px; padding: 4px 16px; border-radius: 12px; background: #2b2b2f; color: #f4f4f2;
  text-align: left; pointer-events: auto;
}
.carrel-pdf .left-out button {
  display: block; min-height: 48px; padding: 0; border: 0; background: none; color: inherit; cursor: pointer;
  font: 600 14px/20px ${SANS}; text-decoration: underline; text-underline-offset: 3px;
}
.carrel-pdf .left-out button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.carrel-pdf .page > .link {
  position: absolute; display: block; box-sizing: border-box; margin: 0; padding: 0; border: 0;
  background: none; border-radius: 2px; cursor: pointer; z-index: 2; appearance: none;
}
/* A line of small print is a hard thing to hit with a finger. */
@media (pointer: coarse) { .carrel-pdf .page > .link::after { content: ''; position: absolute; inset: -6px -4px; } }
/* (A finger leaves its hover behind.) */
@media (hover: hover) {
  .carrel-pdf .page > .link:hover { background: color-mix(in srgb, var(--pdf-accent) 16%, transparent); }
}
.carrel-pdf .page > .link:focus-visible { outline: 2px solid var(--pdf-accent); outline-offset: 1px; }
.carrel-pdf-late {
  position: absolute; left: 50%; bottom: calc(88px + env(safe-area-inset-bottom, 0px)); transform: translateX(-50%);
  padding: 8px 16px; border-radius: 20px; font: 400 14px/20px ${SANS}; white-space: nowrap;
  background: #2b2b2f; color: #f4f4f2; pointer-events: none; z-index: 3;
}
.carrel-pdf .text {
  position: absolute; left: 0; top: 0; overflow: clip; text-align: initial; line-height: 1;
  letter-spacing: normal; word-spacing: normal; transform-origin: 0 0; z-index: 1; forced-color-adjust: none;
  -webkit-text-size-adjust: none; text-size-adjust: none; color-scheme: only light;
  --min-font-size: 1;
  --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
  --min-font-size-inv: calc(1 / var(--min-font-size));
}
.carrel-pdf .text[data-main-rotation='90'] { transform: rotate(90deg) translateY(-100%); }
.carrel-pdf .text[data-main-rotation='180'] { transform: rotate(180deg) translate(-100%, -100%); }
.carrel-pdf .text[data-main-rotation='270'] { transform: rotate(270deg) translateX(-100%); }
.carrel-pdf .text :is(span, br) {
  color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%;
  user-select: text; -webkit-user-select: text;
}
.carrel-pdf .text > span {
  z-index: 1; --font-height: 0; --scale-x: 1; --rotate: 0deg;
  font-size: calc(var(--text-scale-factor) * var(--font-height));
  transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
}
.carrel-pdf .text ::selection { background: rgb(29 107 87 / 0.35); color: transparent; }
.carrel-pdf[data-theme='dark'] .text ::selection { background: rgb(95 199 168 / 0.4); }
.carrel-pdf[data-theme] .text br::selection { background: transparent; }
/* Keeps a selection from jumping to the end of the page when the pointer is between two lines. */
.carrel-pdf .text .end { position: absolute; inset: 100% 0 0; z-index: 0; cursor: default; user-select: none; -webkit-user-select: none; }
.carrel-pdf .text.selecting .end { top: 0; }
@media print { .carrel-pdf { display: none; } }
`;
