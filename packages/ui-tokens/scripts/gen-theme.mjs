// Generates theme.css (Tailwind v4 @theme) from dist/index.js. Run via `pnpm build`.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { light, dark, type, radii, spacingUnit, fonts, shadows } from '../dist/index.js';

const out = [];
const vars = (p, indent = '  ') =>
  Object.entries(p)
    .map(([k, v]) => `${indent}--color-${k}: ${v};`)
    .join('\n');

out.push(`/*
 * @carrel/ui-tokens/theme.css: GENERATED from src/index.ts by scripts/gen-theme.mjs. Do not edit by hand.
 *
 * Tailwind v4 theme for Carrel. Usage (web):  @import "tailwindcss"; @import "@carrel/ui-tokens/theme.css";
 * Colours are semantic: bg-bg, bg-surface, bg-surface-2, text-text, text-text-muted, bg-primary-fill,
 * text-on-primary-fill, bg-tonal, bg-track, bg-progress, text-danger, bg-inverse, ...
 * Light values live in @theme. Dark values apply with a \`.dark\` class on an ancestor (web: <html class="dark">).
 * Following the system is up to the app (toggle .dark from prefers-color-scheme, or on React Native
 * feed cssVars('dark') from the JS export into NativeWind's VariableContextProvider).
 */
`);

out.push('@theme {');
out.push('  --color-*: initial;');
out.push('  --color-white: #ffffff;');
out.push('  --color-black: #000000;');
out.push('  --color-transparent: transparent;');
out.push(vars(light));
out.push('');
out.push(`  --font-sans: ${fonts.stacks.sans};`);
out.push(`  --font-reader: ${fonts.stacks.reader};`);
out.push(`  --font-mono: ${fonts.stacks.mono};`);
out.push('');
out.push(`  --spacing: ${spacingUnit}px;`);
out.push('');
for (const [name, t] of Object.entries(type)) {
  out.push(`  --text-${name}: ${t.fontSize}px;`);
  out.push(`  --text-${name}--line-height: ${t.lineHeight}px;`);
  out.push(`  --text-${name}--font-weight: ${t.fontWeight};`);
  if (t.letterSpacingEm) out.push(`  --text-${name}--letter-spacing: ${t.letterSpacingEm}em;`);
}
out.push('');
out.push('  --radius-*: initial;');
for (const [k, v] of Object.entries(radii)) out.push(`  --radius-${k}: ${v}px;`);
out.push('');
for (const [k, v] of Object.entries(shadows.light))
  out.push(`  --shadow-${k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}: ${v};`);
out.push('}');
out.push('');
out.push('/* Dark theme: add class="dark" to <html> (or any ancestor). */');
out.push('.dark {');
out.push(vars(dark));
for (const [k, v] of Object.entries(shadows.dark))
  out.push(`  --shadow-${k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}: ${v};`);
out.push('}');
out.push('');
out.push('/* Tabular numbers for time labels (text-time / text-time-lg). */');
out.push('@utility tabular { font-variant-numeric: tabular-nums; }');
out.push('');

const file = fileURLToPath(new URL('../theme.css', import.meta.url));
writeFileSync(file, out.join('\n'));
console.log('wrote', file);
