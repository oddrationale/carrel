# Vendored: foliate-js

- Upstream: https://github.com/johnfactotum/foliate-js
- Pinned commit: `78914aef4466eb960965702401634c2cb348e9b1` (2026-05-01)
- Licence: MIT, Copyright (c) 2022 John Factotum. See `LICENSE` in this folder.

foliate-js is not published to npm, so the files Carrel needs are copied here verbatim.

## What is included (EPUB only)

| File | Why |
|---|---|
| `view.js` | `<foliate-view>`, book opening, CFIs, search plumbing (patched, see below) |
| `epub.js` | EPUB parser |
| `epubcfi.js` | EPUB CFI parse/compare/collapse |
| `paginator.js` | reflowable renderer (`flow="scrolled"` is what Carrel uses) |
| `fixed-layout.js` | renderer for pre-paginated EPUBs (imported by `view.js`) |
| `overlayer.js` | SVG overlay for search hits and the saved-place mark |
| `progress.js` | section/TOC progress (book fraction, current TOC item) |
| `search.js`, `text-walker.js` | in-book search |
| `vendor/zip.js` | zip reader foliate uses for EPUBs. This is foliate's own rollup build of [zip.js](https://github.com/gildas-lormeau/zip.js) by Gildas Lormeau, BSD-3-Clause, copied from the same foliate-js commit |

Not included: `comic-book.js`, `fb2.js`, `mobi.js`, `pdf.js`, `tts.js`, `footnotes.js`, `dict.js`,
`opds.js`, `uri-template.js`, `quote-image.js`, `reader.js`, `ui/`, `vendor/fflate.js`, `vendor/pdfjs/`.

## Local changes

- `view.js`: `makeBook` keeps only the EPUB branches (the CBZ/FB2/MOBI/PDF branches dynamically
  imported files that are not vendored, which breaks bundling), the unused `isPDF/isCBZ/isFB2/isFBZ`
  helpers are removed, and `initTTS` throws instead of importing `tts.js`. EPUB, ZIP and the reflowable
  paginator load with the view so opening an ebook can begin right away. `relocate` says the renderer's
  `reason`, so that a new layout isn't taken for reading (`test/scroll.test.mjs`). The exact diff is
  `carrel-view.patch`.
- `fixed-layout.js`: two small fixes, marked `[carrel]`: two centred pages in a row are two spreads (the
  second used to take the place of the first), and going to the other page of the spread on screen lasts
  past the next resize. The exact diff is `carrel-fixed-layout.patch`.
- `paginator.js`: three small changes, marked `[carrel]`. A change of size while a chapter is still loading waits
  for the chapter, instead of laying out a document without a body (`Cannot destructure property 'style'`);
  `test/loading.test.mjs` covers it. A scroll is skipped when it ends where the last reported place left it,
  instead of skipping one scroll after each anchoring: anchoring where the view already is scrolls nothing,
  and the reader's first scroll was lost. A scroll that goes on is reported every 300 ms, not only when it has
  ended, and `reportScroll` tells it at once: for a reader who leaves while the text still moves.
  `test/scroll.test.mjs` covers these. The exact diff is `carrel-paginator.patch`.
- `*.d.ts` files (`view.d.ts`, `epubcfi.d.ts`, `overlayer.d.ts`, `search.d.ts`, `text-walker.d.ts`) are hand-written,
  partial type declarations added by Carrel. They are not part of upstream.

## Updating

1. `git clone https://github.com/johnfactotum/foliate-js && git -C foliate-js checkout <commit>`
2. Copy the files listed above over these ones.
3. Re-apply `carrel-view.patch` (`patch -p1 view.js < carrel-view.patch` style, or by hand) and
   `carrel-fixed-layout.patch` and `carrel-paginator.patch` the same way. `src/fixed.ts` relies on how `fixed-layout.js` lays out its
   frames: `test/fixed.test.mjs` shows whether that still holds.
4. Update the commit above, then `pnpm --filter @carrel/reader build && pnpm --filter @carrel/reader test`.
