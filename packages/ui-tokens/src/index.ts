/**
 * Carrel design tokens.
 *
 * Source: design/ds/tokens.css in the wiki + the values the reviewed prototype settled on
 * (wiki page Design-decisions, "Visual tokens"). This file is the source of truth;
 * `theme.css` (Tailwind v4 `@theme`) is generated from it by `scripts/gen-theme.mjs`.
 *
 * Names are semantic so web and mobile share them:
 *   bg-bg, bg-surface, text-text, text-text-muted, bg-primary-fill, ...
 */

export type ColorName =
  | 'bg'
  | 'surface'
  | 'surface-2'
  | 'border'
  | 'outline'
  | 'text'
  | 'text-muted'
  | 'primary'
  | 'on-primary'
  | 'primary-fill'
  | 'on-primary-fill'
  | 'tonal'
  | 'on-tonal'
  | 'progress'
  | 'track'
  | 'track-strong'
  | 'spoken'
  | 'highlight'
  | 'danger'
  | 'on-danger'
  | 'warning'
  | 'inverse'
  | 'on-inverse'
  | 'inverse-action'
  | 'fab'
  | 'on-fab'
  | 'switch-off'
  | 'focus'
  | 'scrim'
  | 'cover-edge'
  | 'brand'
  | 'on-brand'
  | 'sepia-paper'
  | 'sepia-ink';

export type Palette = Record<ColorName, string>;

/** Light theme. `primary` is the accent for text, icons, switches; `primary-fill` is for filled buttons. */
export const light: Palette = {
  bg: '#fafaf9',
  surface: '#ffffff',
  'surface-2': '#f1f1ef',
  border: '#e4e4e0',
  outline: '#8d8d88',
  text: '#1c1c1a',
  'text-muted': '#62625d',
  primary: '#1d6b57',
  'on-primary': '#ffffff',
  'primary-fill': '#1d6b57',
  'on-primary-fill': '#ffffff',
  tonal: '#e3f1ec',
  'on-tonal': '#1c1c1a',
  progress: '#164838',
  track: '#bdbdb6',
  'track-strong': '#8e8e87',
  spoken: '#cdebe0',
  highlight: '#f6e7a8',
  danger: '#b42318',
  'on-danger': '#ffffff',
  warning: '#8a5a00',
  inverse: '#2b2b29',
  'on-inverse': '#f4f4f2',
  'inverse-action': '#8fdcc2',
  fab: '#cdebe0',
  'on-fab': '#0f4536',
  'switch-off': '#898983',
  focus: '#1d6b57',
  scrim: 'rgba(0, 0, 0, 0.4)',
  'cover-edge': 'rgba(0, 0, 0, 0.08)',
  brand: '#1d6b57',
  'on-brand': '#ffffff',
  'sepia-paper': '#f4ecd8',
  'sepia-ink': '#4a3b2a',
};

/** Dark theme. Primary buttons use #2a7a65 with white text (wiki: Design-decisions). */
export const dark: Palette = {
  bg: '#111113',
  surface: '#18181b',
  'surface-2': '#232327',
  border: '#2c2c31',
  outline: '#6b6b73',
  text: '#ededec',
  'text-muted': '#a1a1a6',
  primary: '#5fc7a8',
  'on-primary': '#0b1f19',
  'primary-fill': '#2a7a65',
  'on-primary-fill': '#ffffff',
  tonal: '#16302a',
  'on-tonal': '#ededec',
  progress: '#81e0c5',
  track: '#4a4a51',
  'track-strong': '#6a6a72',
  spoken: '#1f4a3e',
  highlight: '#4a3f14',
  danger: '#ff8a7a',
  'on-danger': '#1a0503',
  warning: '#f2b84b',
  inverse: '#e9e9e7',
  'on-inverse': '#1c1c1a',
  'inverse-action': '#1d6b57',
  fab: '#1f4a3e',
  'on-fab': '#c9f0e2',
  'switch-off': '#6f6f77',
  focus: '#5fc7a8',
  scrim: 'rgba(0, 0, 0, 0.4)',
  'cover-edge': 'rgba(255, 255, 255, 0.12)',
  brand: '#1d6b57',
  'on-brand': '#ffffff',
  'sepia-paper': '#f4ecd8',
  'sepia-ink': '#4a3b2a',
};

export const colors = { light, dark } as const;
export type ColorSchemeName = keyof typeof colors;

/**
 * What people highlight with. `dot` is for the bar, the dialog and the list; the others are the background of
 * the text on each of the reader's pages. Green stays for read-along and search.
 */
export const highlightColors = {
  yellow: { dot: '#f0cc4c', light: '#f6e7a8', sepia: '#f0dc8e', dark: '#574a14' },
  orange: { dot: '#f0995a', light: '#fbd3b0', sepia: '#f2c596', dark: '#663a17' },
  pink: { dot: '#ec86a4', light: '#f8cfdb', sepia: '#efc2c4', dark: '#642b3e' },
  blue: { dot: '#74aee6', light: '#cbe0f6', sepia: '#c6d5dc', dark: '#1f4468' },
} as const;
export type HighlightColorName = keyof typeof highlightColors;

export type TypeName =
  | 'display'
  | 'title'
  | 'heading'
  | 'body'
  | 'body-strong'
  | 'caption'
  | 'group-label'
  | 'label'
  | 'time'
  | 'time-lg'
  | 'bar-title'
  | 'reader';

export interface TypeStyle {
  fontSize: number;
  lineHeight: number;
  fontWeight: 400 | 500 | 600 | 700;
  /** letter-spacing in em (CSS); multiply by fontSize for React Native's px letterSpacing. */
  letterSpacingEm: number;
  tabularNums?: boolean;
  family: 'sans' | 'reader';
}

/** Type scale (px). UI is Instrument Sans; the reader is Literata. */
export const type: Record<TypeName, TypeStyle> = {
  display: {
    fontSize: 32,
    lineHeight: 40,
    fontWeight: 600,
    letterSpacingEm: -0.02,
    family: 'sans',
  },
  title: { fontSize: 22, lineHeight: 28, fontWeight: 600, letterSpacingEm: -0.01, family: 'sans' },
  heading: { fontSize: 18, lineHeight: 24, fontWeight: 600, letterSpacingEm: 0, family: 'sans' },
  body: { fontSize: 16, lineHeight: 24, fontWeight: 400, letterSpacingEm: 0, family: 'sans' },
  'body-strong': {
    fontSize: 16,
    lineHeight: 24,
    fontWeight: 500,
    letterSpacingEm: 0,
    family: 'sans',
  },
  caption: { fontSize: 14, lineHeight: 20, fontWeight: 400, letterSpacingEm: 0, family: 'sans' },
  'group-label': {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: 600,
    letterSpacingEm: 0,
    family: 'sans',
  },
  label: { fontSize: 12, lineHeight: 16, fontWeight: 500, letterSpacingEm: 0.02, family: 'sans' },
  time: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: 400,
    letterSpacingEm: 0,
    tabularNums: true,
    family: 'sans',
  },
  'time-lg': {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: 400,
    letterSpacingEm: 0,
    tabularNums: true,
    family: 'sans',
  },
  'bar-title': {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: 500,
    letterSpacingEm: -0.01,
    family: 'sans',
  },
  reader: { fontSize: 18, lineHeight: 28, fontWeight: 400, letterSpacingEm: 0, family: 'reader' },
};

export const fonts = {
  sans: 'Instrument Sans',
  reader: 'Literata',
  mono: 'Geist Mono',
  /** CSS font stacks for the web. */
  stacks: {
    sans: '"Instrument Sans", system-ui, -apple-system, "Segoe UI", sans-serif',
    reader: 'Literata, Georgia, serif',
    mono: '"Geist Mono", ui-monospace, "SF Mono", monospace',
  },
} as const;

/** Corner radii (px). */
export const radii = {
  cover: 4,
  sm: 6,
  md: 10,
  lg: 16,
  xl: 28,
  full: 9999,
} as const;

/** Spacing steps (px). Tailwind's base unit is 4px, so `p-4` = 16px, `gap-6` = 24px. */
export const spacing = {
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  12: 48,
} as const;
export const spacingUnit = 4;

/** Fixed component sizes from the prototype (dp). */
export const sizes = {
  topBar: 64,
  navBar: 80,
  navPillWidth: 64,
  navPillHeight: 32,
  row: 56,
  rowTall: 72,
  button: 48,
  buttonSmall: 40,
  iconButton: 48,
  miniPlayer: 68,
  switchWidth: 52,
  switchHeight: 32,
  gradeButton: 60,
  playButton: 76,
  playerCover: 256,
  progressBar: 4,
} as const;

/** Shadows as CSS strings (web) — React Native apps map these to elevation/boxShadow. */
export const shadows = {
  light: {
    cover: '0 1px 2px rgba(0,0,0,0.10), 0 4px 12px rgba(0,0,0,0.08)',
    sheet: '0 8px 24px rgba(0,0,0,0.08), 0 1px 2px rgba(0,0,0,0.06)',
    bottomSheet: '0 -4px 24px rgba(0,0,0,0.12)',
    fab: '0 3px 8px rgba(0,0,0,0.16), 0 1px 3px rgba(0,0,0,0.12)',
    snackbar: '0 4px 12px rgba(0,0,0,0.18)',
    segment: '0 1px 3px rgba(0,0,0,0.14)',
  },
  dark: {
    cover: '0 1px 2px rgba(0,0,0,0.5)',
    sheet: '0 8px 24px rgba(0,0,0,0.6)',
    bottomSheet: '0 -4px 24px rgba(0,0,0,0.12)',
    fab: '0 3px 8px rgba(0,0,0,0.16), 0 1px 3px rgba(0,0,0,0.12)',
    snackbar: '0 4px 12px rgba(0,0,0,0.18)',
    segment: '0 1px 3px rgba(0,0,0,0.14)',
  },
} as const;

/**
 * Calm placeholder cover colours (prototype `BOOKS` in proto_logic.js): background + ink.
 * The server derives `coverColor` from a title hash; clients pick the ink from this table.
 */
export const coverPalette = [
  { bg: '#1f3a4d', ink: '#f2efe6' },
  { bg: '#b4532a', ink: '#fff6ea' },
  { bg: '#f1efe9', ink: '#1d1d1b' },
  { bg: '#c9d6cf', ink: '#23332c' },
  { bg: '#2d2a26', ink: '#e9dcc4' },
  { bg: '#e8d3c7', ink: '#5a2a1f' },
] as const;

/** Ink colour for a placeholder cover background: the palette's pair when known, otherwise by luminance. */
export function coverInk(bg: string): string {
  const hit = coverPalette.find((c) => c.bg.toLowerCase() === bg.toLowerCase());
  if (hit) return hit.ink;
  const n = parseInt(bg.replace('#', '').slice(0, 6), 16);
  if (Number.isNaN(n)) return '#f2efe6';
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.7 ? '#1d1d1b' : '#f2efe6';
}

/** Map of `--color-<name>` CSS variables for a scheme (handy for NativeWind's VariableContextProvider). */
export function cssVars(scheme: ColorSchemeName): Record<`--color-${ColorName}`, string> {
  const p = colors[scheme];
  const out = {} as Record<`--color-${ColorName}`, string>;
  for (const k of Object.keys(p) as ColorName[]) out[`--color-${k}`] = p[k];
  return out;
}

/** The study nook, on its tile of 512 × 512. The icon files are made from apps/mobile/assets/study-nook.svg. */
export const logo = {
  tile: '#63352a',
  parts: [
    { d: 'M100 210 245 123V259L129 327V365L100 382Z', fill: '#fff6ea' },
    { d: 'M412 210 267 123V259L383 327V365L412 382Z', fill: '#ffdab0' },
    { d: 'M256 277 362 341 256 403 150 341Z', fill: '#ffbe60' },
  ],
} as const;

const tokens = {
  light,
  dark,
  colors,
  type,
  fonts,
  radii,
  spacing,
  spacingUnit,
  sizes,
  shadows,
  coverPalette,
  highlightColors,
};
export default tokens;
