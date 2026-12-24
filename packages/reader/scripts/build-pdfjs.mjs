// Puts what PDF.js loads by itself into dist/pdfjs-<version>/ (src/pdf/assets.ts names it): the worker with
// Carrel's patch, character maps, fonts, colour profiles and image decoders, each with its license.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { minify } from 'vite-plus';
import { PDFJS_DIR, PDFJS_VERSION } from '../src/pdf/assets.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const from = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const out = resolve(root, 'dist', PDFJS_DIR);

const { version } = JSON.parse(readFileSync(resolve(from, 'package.json'), 'utf8'));
if (version !== PDFJS_VERSION)
  throw new Error(`pdfjs-dist is ${version}: change PDFJS_VERSION in src/pdf/assets.ts too`);

let worker = readFileSync(resolve(from, 'legacy/build/pdf.worker.mjs'), 'utf8');

/** Replaces a piece that has to be there exactly once, so an update of PDF.js can't lose the patch quietly. */
const patch = (before, after) => {
  if (worker.split(before).length !== 2)
    throw new Error(`The patch for PDF.js no longer fits. It looked for:\n${before}`);
  worker = worker.replace(before, () => after);
};

// Many PDFs, scans above all, list all their pages in one array. PDF.js reads every page before the one it
// wants (and, at the top of the tree, every page there is) to find out how many pages each entry stands for.
// With the pages spread through a big file, opening it fetched pieces from all over it. When there are as
// many entries as pages, each entry is a page, and its place in the array is its number.
patch(
  `      for (let last = kids.length - 1; last >= 0; last--) {
        const lastKid = kids[last];
        nodesToVisit.push(lastKid);`,
  `      if (count === kids.length) {
        const kid = kids[pageIndex - currentPageIndex];
        const page = kid instanceof Ref ? await xref.fetchAsync(kid) : kid;
        if (page instanceof Dict && !page.has("Kids")) {
          if (!(kid instanceof Ref)) {
            return [page, null];
          }
          pageKidsCountCache.put(kid, 1);
          pageIndexCache.put(kid, pageIndex);
          return [page, kid];
        }
      }
      for (let last = kids.length - 1; last >= 0; last--) {
        const lastKid = kids[last];
        nodesToVisit.push(lastKid);`,
);
// The same the other way round, for the contents list and links: which number is this page?
patch(
  `    const xref = this.xref;
    let total = 0,
      ref = pageRef;`,
  `    const xref = this.xref;
    const allKids = await this.toplevelPagesDict.getAsync("Kids");
    if (Array.isArray(allKids) && allKids.length === this.toplevelPagesDict.getRaw("Count")) {
      const index = allKids.findIndex(kid => kid instanceof Ref && isRefsEqual(kid, pageRef));
      if (index >= 0) {
        return index;
      }
    }
    let total = 0,
      ref = pageRef;`,
);

const { code, errors } = await minify('pdf.worker.mjs', worker, { module: true });
if (errors?.length) throw new Error(errors.map((e) => e.message).join('\n'));
mkdirSync(out, { recursive: true });
writeFileSync(
  resolve(out, 'pdf.worker.mjs'),
  `/* PDF.js ${version}, Copyright Mozilla Foundation, Apache License 2.0 (see LICENSE).
   Changed for Carrel: finds pages in a flat page tree without reading the others
   (packages/reader/scripts/build-pdfjs.mjs). */\n${code}\n`,
);

cpSync(resolve(from, 'LICENSE'), resolve(out, 'LICENSE'));
for (const dir of ['cmaps', 'standard_fonts', 'iccs'])
  cpSync(resolve(from, dir), resolve(out, dir), { recursive: true });
// (Without quickjs, which is there to run a PDF's own scripts. Carrel never does.)
cpSync(resolve(from, 'wasm'), resolve(out, 'wasm'), {
  recursive: true,
  filter: (src) => !/quickjs/i.test(src),
});
console.log(`[reader] PDF.js ${version} is in dist/${PDFJS_DIR}/`);
