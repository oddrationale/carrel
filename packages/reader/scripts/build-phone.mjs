// Makes the reader page that is part of the Android app, for books on the phone, in dist/phone/:
//   reader.html  one file with everything in it: scripts, styles and fonts
//   pdfjs.bin    what PDF.js loads by itself, one after the other. The page knows where each part is.
// Run it after build-pdfjs.mjs. See "The page in the app" in README.md.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite-plus';
import { PDFJS_DIR } from '../src/pdf/assets.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pdfjs = join(root, 'dist', PDFJS_DIR);
const out = join(root, 'dist/phone');

// (Colour profiles are only read by a worker that can load them itself. PDF.js does without.)
const names = [
  'pdf.worker.mjs',
  ...['cmaps', 'standard_fonts', 'wasm'].flatMap((dir) =>
    readdirSync(join(pdfjs, dir))
      .filter((name) => !name.startsWith('LICENSE'))
      .sort()
      .map((name) => `${dir}/${name}`),
  ),
];
const parts = {};
const bodies = [];
let at = 0;
for (const name of names) {
  const body = readFileSync(join(pdfjs, name));
  parts[name] = [at, (at += body.length)];
  bodies.push(body);
}

const { output } = await build({
  configFile: false,
  root,
  logLevel: 'warn',
  define: { PDFJS_PARTS: JSON.stringify(parts) },
  build: {
    write: false,
    target: 'es2022',
    assetsInlineLimit: () => true,
    chunkSizeWarningLimit: 10_000,
    rolldownOptions: {
      input: join(root, 'src/phone-page.ts'),
      output: { format: 'es', codeSplitting: false },
    },
  },
});
if (output.length !== 1 || output[0].type !== 'chunk' || output[0].imports.length)
  throw new Error(`The page isn't one file: ${output.map((o) => o.fileName).join(', ')}`);
// (Neither may stand in a script that is part of a page.)
const script = `\n${output[0].code.replaceAll('</script', '<\\/script').replaceAll('<!--', '<\\!--')}\n`;

// Only this very script runs, whatever is in a book, and nothing is loaded from anywhere: there is no
// address in here besides blob: and data:, which are what the page itself has in its hands. The frames with
// the chapters and PDF.js's worker go by the same policy. (WebAssembly is for that worker.)
const policy = [
  "default-src 'none'",
  `script-src 'sha256-${createHash('sha256').update(script).digest('base64')}' 'wasm-unsafe-eval'`,
  'worker-src blob:',
  "style-src 'unsafe-inline' blob:",
  'img-src blob: data:',
  'font-src blob: data:',
  'media-src blob:',
  'connect-src blob:',
  'frame-src blob:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const once = (html, before, after) => {
  if (html.split(before).length !== 2) throw new Error(`reader.html no longer has ${before}`);
  return html.replace(before, () => after);
};
let html = readFileSync(join(root, 'reader.html'), 'utf8');
html = once(
  html,
  '<meta charset="utf-8" />',
  `<meta charset="utf-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`,
);
html = once(
  html,
  '<script type="module" src="./src/standalone.ts"></script>',
  `<script type="module">${script}</script>`,
);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'reader.html'), html);
writeFileSync(join(out, 'pdfjs.bin'), Buffer.concat(bodies));
const kb = (n) => `${Math.round(n / 1024)} KB`;
console.log(`[reader] dist/phone/: reader.html (${kb(html.length)}), pdfjs.bin (${kb(at)})`);
