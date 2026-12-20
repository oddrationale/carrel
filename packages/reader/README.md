# @carrel/reader

Carrel's EPUB reader, built on [foliate-js](https://github.com/johnfactotum/foliate-js) (vendored, MIT,
see `vendor/foliate-js/README-VENDOR.md`). It ships in two forms:

1. **A library** (`createReader`) with no framework dependency, used directly by the web app.
2. **A standalone page**, `dist/reader.html` (also copied to `dist/index.html`). The server serves it at
   `/reader/` for the Android WebView. It also works in an iframe or a plain browser.

Layout is a scrolled flow within each section (no pages). Text is Literata 18/28 (bundled, OFL), with a
1.5em indent between paragraphs and no paragraph spacing. The measure is about 36em. Hyphenation is
limited (`hyphenate-limit-chars: 12 6 6`). The book's images are kept, and headings keep their
alignment but get calmer sizes. There is a 28px fade at the bottom and a 12px fade at the top once
you have scrolled. When the reader opens at a saved place, a 3px accent mark sits in the margin
beside the last-read sentence until the reader scrolls. Search hits get a tonal fill and a 2px
accent underline. Themes are light, sepia and dark, with colours from `docs/design/ds/tokens.css`.

## Build, dev, test

```sh
pnpm --filter @carrel/reader build      # vite → dist/reader.html + assets, tsc → dist/lib (+ dist/vendor, dist/fonts)
pnpm --filter @carrel/reader typecheck
pnpm --filter @carrel/reader test       # headless Chromium e2e (downloads Moby-Dick to data/test-books/)
pnpm --filter @carrel/reader dev        # vite dev server; open /reader.html?src=/@fs/<abs path to an .epub>
```

The test writes screenshots (390×844 @2x) to `data/reader-shots/`. It needs `playwright-core`
(`PLAYWRIGHT_CORE=/path/to/playwright-core`) and Chromium (`CHROMIUM=/path/to/chrome`, or the default
`~/.cache/ms-playwright/chromium-*`).

## Library API (web)

```ts
import { createReader, type RelocateEvent } from '@carrel/reader'

const reader = createReader(containerEl, {
  bookUrl: edition.files[0].url,            // fetched with fetch(); cookie auth works, or append ?t=<token>
  start: progress?.locator,                 // { cfi?, href?, fraction? } (editionId is ignored)
  theme: 'light',                           // 'light' | 'sepia' | 'dark'
  fontSize: 18,                             // px; line height follows 28/18
  onRelocate(e: RelocateEvent) {
    // e.locator = { cfi, href, fraction }   → PUT /progress/:editionId with { ...e.locator, editionId }
    // e.fraction (0..1 of the book), e.chapterLabel ("Chapter 1 · Loomings"), e.chapterTitle (raw TOC label),
    // e.minutesLeftInChapter (~250 wpm), e.sectionIndex, e.sectionCount
  },
  onToc(items) {},                          // [{ label, href, level }]
  onReady({ title, sectionCount }) {},
  onError(err) {},
  onTap({ x, y }) {},                       // tap on text (not a link or a selection), 0..1 coordinates
})

await reader.ready
await reader.goTo(locatorOrHrefOrCfi)                 // TOC hrefs, server spine hrefs, CFIs, { fraction }
await reader.goTo(hit.cfi, { highlight: true })       // open a search hit, with the hit mark
for await (const hit of reader.search('call me ishmael')) {
  // { cfi, excerpt, pre, match, post, chapterLabel, href }
}
await reader.goToFirstMatch(passage.href, passage.snippet)  // server search hit (section href + phrase; <mark> ok)
await reader.highlightPhrase('quoted phrase')                // mark a phrase in the current section, don't move
reader.clearHighlights()
reader.setTheme('dark')
reader.setFontSize(20)
await reader.nextSection(); await reader.prevSection()
await reader.scroll(1, 'page')                        // or 'line'; keyboard: wire PageDown/Space/arrows to this
reader.location; reader.toc
reader.destroy()
```

The container needs a height (the reader fills it). The package is ESM with types. It imports
`dist/vendor/foliate-js/*.js` and loads `dist/fonts/*.woff2` via `new URL(…, import.meta.url)`, so
Vite bundles everything without extra configuration. Keyboard: arrow keys, PageUp/PageDown and Space
work while the book has focus. Scrolling past the end of a section (wheel, a swipe that starts at the
end, or PageDown) goes on to the next section. Each section also ends with a "Continue reading"
button.

## Standalone page (Android WebView, iframes)

### URL

```
${server}/reader/?src=<file URL>&edition=<editionId>&start=<JSON locator>&theme=<light|sepia|dark>&fontSize=<px>
```

- `src` (**required**): the EPUB's URL, already carrying `?t=<token>` if needed. It may be absolute, or
  relative to `/reader/`. Use the edition's file:
  `src=${encodeURIComponent(`${server}/api/v1/files/${edition.files[0].id}?t=${token}`)}`
  (or `../api/v1/files/<id>?t=<token>`). If you pass `t` separately and `src` has no `t=`, the page
  appends it.
- `edition` (optional): echoed back as `locator.editionId` in `relocate` messages.
- `start` (optional): a JSON-encoded `Locator` (`{"cfi":"epubcfi(…)","href":"…","fraction":0.12}`) or
  a bare CFI. Opens there and shows the saved-place mark.
- `q` + `href` (optional): open a server search hit. `href` is the passage's spine href and `q` is the
  phrase or snippet. These take precedence over `start`.
- `theme` (default: follows `prefers-color-scheme`) and `fontSize` (default 18).

Example: `https://carrel.example/reader/?src=https%3A%2F%2Fcarrel.example%2Fapi%2Fv1%2Ffiles%2F<fileId>%3Ft%3D<token>&edition=<editionId>&theme=dark`

The page shows only the text. The app draws its own app bar and footer
("3% of book · About 6 min left in chapter") from `relocate`.

### Messages from the reader

They are sent as `window.ReactNativeWebView.postMessage(JSON.stringify(msg))`. Inside an iframe they
also go out as `window.parent.postMessage(msg, '*')`.

| `type` | fields |
|---|---|
| `ready` | `title`, `sectionCount` |
| `toc` | `items: { label, href, level }[]` |
| `relocate` | `locator: { editionId?, cfi, href, fraction }`, `fraction`, `chapterLabel`, `chapterTitle`, `minutesLeftInChapter`, `sectionIndex`, `sectionCount` |
| `searchResults` | `query`, `hits: { cfi, excerpt, pre, match, post, chapterLabel, href }[]` (first 300), `total`, `done: true` |
| `matchResult` | `href`, `found` (after `goToFirstMatch` or `q`/`href`) |
| `tap` | `x`, `y` (0..1). A tap on the text. Use it to toggle the app's chrome |
| `error` | `message` |

### Commands to the reader

Call `window.carrel.handle(cmd)` (an object or a JSON string), for example from
`webViewRef.injectJavaScript(\`window.carrel.handle(${JSON.stringify(cmd)}); true;\`)`. A `message`
event whose data is the command (object or JSON string) works too, from `postMessage` into the WebView
or an iframe.

| `type` | fields |
|---|---|
| `goTo` | one of `cfi`, `href`, `fraction`, `locator`, `target`; optional `highlight: true` (search hit mark) |
| `search` | `query` |
| `clearSearch` | |
| `goToFirstMatch` | `href`, `phrase` (or `q`) |
| `highlightPhrase` | `text` |
| `setTheme` | `theme` |
| `setFontSize` | `size` |
| `nextSection` / `prevSection` | |

Save progress on `relocate`, debounced: `PUT /api/v1/progress/:editionId` with
`{ locator, fraction, label: chapterLabel, clientUpdatedAt }`. Reopening with that `locator` as
`start` lands on exactly the same CFI.
