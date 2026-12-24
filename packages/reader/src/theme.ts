import type { ReaderTheme } from './types.js';

export interface Palette {
  bg: string;
  ink: string;
  muted: string;
  accent: string;
  tonal: string;
  border: string;
  scheme: 'light' | 'dark';
  /** How the tonal search-hit fill blends with the text under it. */
  blend: 'multiply' | 'screen';
  /**
   * Read-along tint, as drawn: the overlay sits on top of the text and blends (`blend`), so this is
   * the fill that comes out as the `--spoken` token on the page (#cdebe0 on light paper, #1f4a3e on
   * dark). Sepia uses the light fill, which gives a soft green (#c8dec2) on the sepia paper.
   */
  spoken: string;
}

// Values from design/ds/tokens.css in the wiki (sepia paper/ink are `--reader-sepia-*`).
export const palettes: Record<ReaderTheme, Palette> = {
  light: {
    bg: '#fafaf9',
    ink: '#1c1c1a',
    muted: '#62625d',
    accent: '#1d6b57',
    tonal: '#e3f1ec',
    border: '#e4e4e0',
    scheme: 'light',
    blend: 'multiply',
    spoken: '#d1f0e5',
  },
  sepia: {
    bg: '#f4ecd8',
    ink: '#4a3b2a',
    muted: '#7a6a55',
    accent: '#1d6b57',
    tonal: '#dde5cf',
    border: '#e2d6bb',
    scheme: 'light',
    blend: 'multiply',
    spoken: '#d1f0e5',
  },
  dark: {
    bg: '#111113',
    ink: '#ededec',
    muted: '#a1a1a6',
    accent: '#5fc7a8',
    tonal: '#16302a',
    border: '#2c2c31',
    scheme: 'dark',
    blend: 'screen',
    spoken: '#0f3d2e',
  },
};

export const DEFAULT_FONT_SIZE = 18;
/** 18/28: the reader's line grid. */
export const lineHeightFor = (fontSize: number) => Math.round((fontSize * 28) / 18);
/** Measure: ~36em of text plus 24px side padding each side. */
export const SIDE_PADDING = 24;
export const maxInlineSizeFor = (fontSize: number) => Math.round(fontSize * 36 + SIDE_PADDING * 2);

/** In the page inside the Android app the font itself is in the address. Every chapter would get a copy. */
const short = ({ href }: URL): string => {
  const [head = '', data] = href.startsWith('data:') ? href.split(';base64,') : [];
  if (!data) return href;
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: head.slice(5) }));
};

export const fontUrls = {
  roman: short(new URL('../fonts/Literata-Latin.woff2', import.meta.url)),
  italic: short(new URL('../fonts/Literata-Latin-Italic.woff2', import.meta.url)),
  extendedRoman: short(new URL('../fonts/Literata-Extended.woff2', import.meta.url)),
  extendedItalic: short(new URL('../fonts/Literata-Extended-Italic.woff2', import.meta.url)),
};

const LATIN = 'U+0-FF,U+300-36F,U+2000-206F,U+20AC,U+2122,U+2212,U+2215,U+FEFF,U+FFFD';
const EXTENDED =
  'U+100-2FF,U+370-1FFF,U+2070-20AB,U+20AD-2121,U+2123-2211,U+2213-2214,U+2216-FEFE,U+FF00-FFFC,U+FFFE-10FFFF';

const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** CSS injected after the book's own styles (so it wins where it must). */
export function bookCss(
  theme: ReaderTheme,
  fontSize: number,
  viewportHeight = 0,
  paged = false,
): string {
  const p = palettes[theme];
  const lh = lineHeightFor(fontSize);
  return `
@namespace epub "http://www.idpf.org/2007/ops";
@font-face {
  font-family: "Carrel Literata";
  src: url("${fontUrls.roman}") format("woff2");
  font-weight: 200 900; font-style: normal; font-display: swap;
  unicode-range: ${LATIN};
}
@font-face {
  font-family: "Carrel Literata";
  src: url("${fontUrls.italic}") format("woff2");
  font-weight: 200 900; font-style: italic; font-display: swap;
  unicode-range: ${LATIN};
}
@font-face {
  font-family: "Carrel Literata";
  src: url("${fontUrls.extendedRoman}") format("woff2");
  font-weight: 200 900; font-style: normal; font-display: swap;
  unicode-range: ${EXTENDED};
}
@font-face {
  font-family: "Carrel Literata";
  src: url("${fontUrls.extendedItalic}") format("woff2");
  font-weight: 200 900; font-style: italic; font-display: swap;
  unicode-range: ${EXTENDED};
}
html {
  color-scheme: ${p.scheme};
  background: ${p.bg} !important;
  color: ${p.ink} !important;
  -webkit-text-size-adjust: none; text-size-adjust: none;
  -webkit-tap-highlight-color: transparent;
}
body {
  background: transparent !important;
  color: inherit !important;
  font-family: "Carrel Literata", Literata, Georgia, serif !important;
  font-size: ${fontSize}px !important;
  line-height: ${lh}px !important;
  font-weight: 400;
  font-optical-sizing: auto;
  font-kerning: normal;
  font-variant-ligatures: common-ligatures;
  padding: ${paged ? `0 ${SIDE_PADDING}px` : `16px ${SIDE_PADDING}px ${lh * 2}px`} !important;
  box-sizing: border-box !important;
  text-align: start;
  -webkit-hyphens: auto; hyphens: auto;
  hyphenate-limit-chars: 12 6 6;
  -webkit-hyphenate-limit-before: 6; -webkit-hyphenate-limit-after: 6;
  text-wrap: pretty;
  overflow-wrap: break-word;
  widows: 2; orphans: 2;
}
/* Colours: the book's own colours would fight the theme (black text on dark). */
body *:not(a):not(a *) {
  color: inherit !important;
  background-color: transparent !important;
  border-color: ${p.border} !important;
}
a, a * { color: ${p.accent} !important; text-decoration: none !important; }
a[href^="http"], a[href^="mailto"] { text-decoration: underline 1px !important; text-underline-offset: 3px; }
::selection { background: ${p.tonal}; color: inherit; }

/* Body text: one line grid, no paragraph spacing, indent only between paragraphs. */
p, li, blockquote, dd, dt { line-height: ${lh}px !important; }
p, li, blockquote, dd { text-align: start; }
[align="left"] { text-align: left; } [align="right"] { text-align: right; }
[align="center"] { text-align: center; } [align="justify"] { text-align: start; }
p { margin-top: 0 !important; margin-bottom: 0 !important; text-indent: 0 !important; }
p + p { text-indent: 1.5em !important; }
p[align="center"] + p, p[style*="center"], p[align="center"] { text-indent: 0 !important; }
blockquote { margin: ${lh}px 0 ${lh}px 1.5em !important; }

/* Headings: keep the book's choices, calm the sizes. */
h1, h2, h3, h4, h5, h6 {
  font-family: "Carrel Literata", Literata, Georgia, serif !important;
  font-weight: 600 !important;
  font-style: normal;
  letter-spacing: normal !important;
  text-indent: 0 !important;
  -webkit-hyphens: manual; hyphens: manual;
  text-wrap: balance;
  margin-top: ${lh * 2}px !important;
  margin-bottom: ${lh}px !important;
  padding-top: 0 !important; padding-bottom: 0 !important;
  page-break-before: auto !important; break-before: auto !important;
}
h1 { font-size: 1.6em !important; line-height: 1.3 !important; }
h2 { font-size: 1.4em !important; line-height: 1.35 !important; }
h3 { font-size: 1.15em !important; line-height: 1.4 !important; }
h4, h5, h6 { font-size: 1em !important; line-height: ${lh}px !important; }
body > :is(h1, h2, h3):first-child { margin-top: 0 !important; }

img { max-width: 100% !important; height: auto; }
${viewportHeight > 0 ? `img, svg, video { max-height: ${Math.round(viewportHeight - lh * 2)}px !important; object-fit: contain; }` : ''}
svg { max-width: 100%; }
hr { border: 0 !important; border-top: 1px solid ${p.border} !important; margin: ${lh}px auto !important; width: 40%; }
pre { white-space: pre-wrap !important; font-size: 0.85em; line-height: 1.5; }
table { max-width: 100%; }
sup, sub { line-height: 0; }
aside[epub|type~="footnote"], aside[epub|type~="endnote"],
aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }

/* Carrel's own end-of-section control (not part of the book). */
[data-carrel-ui] {
  display: ${paged ? 'none' : 'block'} !important;
  margin: ${lh * 2}px 0 ${lh}px !important;
  text-align: center !important;
  text-indent: 0 !important;
  font-family: ${SANS} !important;
  -webkit-hyphens: manual; hyphens: manual;
}
[data-carrel-ui] button {
  all: unset;
  box-sizing: border-box;
  display: inline-flex; flex-direction: column; align-items: center; gap: 2px;
  max-width: 100%;
  padding: 12px 24px;
  border: 1px solid ${p.border} !important;
  border-radius: 16px;
  cursor: pointer;
  font: 500 15px/20px ${SANS};
  color: ${p.accent} !important;
}
[data-carrel-ui] button span { color: ${p.muted} !important; font: 400 13px/18px ${SANS}; }
[data-carrel-ui] button:focus-visible { outline: 2px solid ${p.accent}; outline-offset: 2px; }
`;
}

/** Space above and below the text of a page (paginated flow). */
export const PAGE_MARGIN = 20;

/** Fades over the scrolled text: 28px at the bottom, 12px at the top once scrolled. */
export function fadeMask(scrolled: boolean): string {
  return scrolled
    ? 'linear-gradient(to bottom, transparent, #000 12px, #000 calc(100% - 28px), transparent)'
    : 'linear-gradient(to bottom, #000 calc(100% - 28px), transparent)';
}
