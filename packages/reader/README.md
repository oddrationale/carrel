# @carrel/reader

Carrel's EPUB reader, built on [foliate-js](https://github.com/johnfactotum/foliate-js) (vendored, MIT,
see `vendor/foliate-js/README-VENDOR.md`). It ships in two forms:

1. **A library** (`createReader`) with no framework dependency, used directly by the web app.
2. **A standalone page**, `dist/reader.html` (also copied to `dist/index.html`). The server serves it at
   `/reader/` for the Android WebView. It also works in an iframe or a plain browser.

Layout is a scrolled flow within each section, or pages (`flow: 'paginated'`): one column on a phone, two
on a wide screen, turned by a swipe, the wheel, the arrow keys or a tap near the left or right edge. Text is Literata 18/28 (bundled, OFL), with a
1.5em indent between paragraphs and no paragraph spacing. The measure is about 36em. Hyphenation is
limited (`hyphenate-limit-chars: 12 6 6`). The book's images are kept, and headings keep their
alignment but get calmer sizes. There is a 28px fade at the bottom and a 12px fade at the top once
you have scrolled. When the reader opens at a saved place, a 3px accent mark sits in the margin
beside the last-read sentence until the reader scrolls. Search hits get a tonal fill and a 2px
accent underline. Themes are light, sepia and dark, with colours from `packages/ui-tokens` (design source: `design/ds/tokens.css` in the [wiki](https://github.com/oddrationale/carrel/wiki/Design-assets)).
Read-along (with an aligned audiobook) gives the spoken phrase or paragraph the calm `spoken` tint
and a 3px accent rule in the left margin beside its lines, and the page follows the voice.

Books with a **fixed layout** (picture books, comics, some textbooks: `rendition:layout` is
`pre-paginated`) bring their own pages, which are shown whole, fitted to the screen: one at a time on a
screen taller than it is wide, and two side by side on a wide one, unless the book says `spread: none`, or
leaves it open and has pages wider than tall. They always go page by page, with the same taps, keys, swipes
and wheel as pages of text (pinch to zoom; a swipe then moves the page about). Text size and layout don't
apply, and the theme only colours what is around the pages. Progress counts pages, the saved place is a page
(so there is no saved-place mark), a book opens at its cover, and there are no minutes left in the chapter.
Search hits, selections and read-along work on pages that have text. `src/fixed.ts` makes foliate-js's
fixed-layout renderer answer to what the rest of the reader expects of the paginator, and keeps the two
pages before and after the screen loaded.

## Build, dev, test

```sh
pnpm --filter @carrel/reader build      # vite → dist/reader.html + assets, tsc → dist/lib (+ dist/vendor, dist/fonts)
pnpm --filter @carrel/reader typecheck
pnpm exec vp run --filter @carrel/reader test   # headless Chromium e2e; add --no-cache to run remembered passes again
pnpm --filter @carrel/reader dev        # vite dev server; open /reader.html?src=/@fs/<abs path to an .epub>
```

The tests write screenshots (390×844 @2x) to `data/reader-shots/` (`ra-*.png` for read-along, `pg-*.png` for pages, `fx-*.png` for a fixed layout). They
need `playwright-core` (`PLAYWRIGHT_CORE=/path/to/playwright-core`) and Chromium
(`CHROMIUM=/path/to/chrome`, or the default `~/.cache/ms-playwright/chromium-*`; `mise run setup:browser`).
`render.test.mjs` uses Moby-Dick (Gutenberg), `read-along` and `pages*` Standard Ebooks' *Alice's Adventures in
Wonderland*; both are downloaded once into `~/.cache/carrel/test-books/`. `fixed.test.mjs`, `hostile.test.mjs` and `loading.test.mjs` make their own books.
The pages are served with the server's own content policy (`apps/server/src/api/csp.ts`). `read-along.test.mjs`
imports the server's `apps/server/src/worker/epub.ts` directly (Node 24 strips the types) to check
that every paragraph the server extracts is found with the same text at the same index here.

## Library API (web)

```ts
import { createReader, type RelocateEvent } from '@carrel/reader'

const reader = createReader(containerEl, {
  bookUrl: edition.files[0].url,            // fetched with fetch(), so the session cookie goes along
  start: progress?.locator,                 // { cfi?, href?, fraction? } (editionId is ignored)
  theme: 'light',                           // 'light' | 'sepia' | 'dark'
  fontSize: 18,                             // px; line height follows 28/18
  flow: 'scrolled',                         // or 'paginated'
  onRelocate(e: RelocateEvent) {
    // e.locator = { cfi, href, fraction }   → PUT /progress/:editionId with { ...e.locator, editionId }
    // e.fraction (0..1 of the book), e.chapterLabel ("Chapter 1 · Loomings"), e.chapterTitle (raw TOC label),
    // e.minutesLeftInChapter (~250 wpm), e.sectionIndex, e.sectionCount
  },
  onToc(items) {},                          // [{ label, href, level }]
  onReady({ title, sectionCount, layout }) {},       // layout: 'reflowable' | 'fixed' (see above)
  onError(err) {},
  onTap({ x, y }) {},                       // tap on text (not a link or a selection), 0..1 coordinates.
                                            // In pages, a tap near an edge turns the page instead
  onSelect(sel) {},                         // { text, cfi, href } once a selection settles, null when it goes away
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
reader.setFlow('paginated')                           // keeps the place
reader.clearSelection()
await reader.nextSection(); await reader.prevSection()
await reader.scroll(1, 'page')                        // or 'line'; keyboard: wire PageDown/Space/arrows to this
await reader.turn('right')                            // paginated: to the page on that side; for left and right arrow keys
reader.location; reader.toc
reader.destroy()
```

### Read-along

```ts
const reader = createReader(el, { /* … */, onReadAlongSeek({ spanIndex }) { audio.currentTime = spans[spanIndex].startMs / 1000 } })

reader.readAlong.setSpans(spans, 'phrase')      // or 'paragraph'; spans in audio order (see below)
const from = await reader.readAlong.spanAt()    // first span at/after the reading place (or a locator: CFI, href, href + para, fraction)
await reader.readAlong.highlight(i)             // as the audio plays; null = no highlight (e.g. "This part isn't synced")
await reader.readAlong.spokenAt(ms)             // a few times a second while it plays: turns the page inside a long span
reader.readAlong.isOnScreen(i)                  // is that span on the page being shown?
await reader.readAlong.textOf(i)                // the text span i covers, as the reader finds it (for checks)
reader.readAlong.active; reader.readAlong.current
reader.readAlong.clear()                        // read-along off
```

A span is `{ href, para, start?, end?, startMs, endMs }`:

- `href`: the spine item's href as the server stores it (a path in the zip, e.g. `epub/text/chapter-1.xhtml`;
  TOC-style relative hrefs work too).
- `para`: the paragraph index in that spine item, counted exactly as the server counts `text_segments.para`
  (`extractParagraphs` in `apps/server/src/worker/epub.ts`): a paragraph is a run of text between the start
  or end of any block element (`p`, `div`, `section`, `li`, `h1`–`h6`, `blockquote`, `td`, `figcaption`, `br`,
  `hr`, … the server's `BLOCK` list), at any depth; text inside `script`, `style`, `head`, `title`, `svg` and
  `math` doesn't count; empty runs are not paragraphs. `src/paragraphs.ts` mirrors it on the section's DOM.
- `start` / `end` (optional, phrase spans): character offsets into that paragraph's text **as the server
  extracted it**: every run of JS `\s` (spaces, line breaks, NBSP, hair spaces, …) collapsed to one space,
  then trimmed. UTF-16 code units (JS string indices), `end` exclusive. Absent: the whole paragraph.

`highlight(i)` draws the tint (one rounded box per line: the text box plus 2px, like `.spoken.now` in the
prototype) and the rule (3px, 14px left of the text column, from the first line to the last; one per
column in paginated layout), cross-fading over 200ms (none with `prefers-reduced-motion`). If the span is
in another section the reader goes there. In scrolled layout, a span that is above 30% or below 70% of the
screen is brought to about a third of the way down, on the line grid; in paginated layout the reader turns
to its page. Within 4 seconds of the reader scrolling, swiping, using the keyboard, or calling
`scroll`/`goTo`/`nextSection`/`prevSection`, `highlight` only draws (if the span is on screen) and doesn't
move the page; the next call after that follows again. The saved-place mark goes away once a span is
highlighted.

A span can go on past the page. `spokenAt(ms)` judges how far into the span the voice is by its letters,
and turns the page (or scrolls, once the voice is 80% down the screen) as it gets there. It only moves
forward, from a page that shows some of the span, and keeps to the same 4 quiet seconds.

While spans are set, a tap on a paragraph (not a link or a selection) calls `onReadAlongSeek` with the span
under the finger (phrase spans: the one containing the tapped character, else the nearest in that
paragraph; paragraph spans: that paragraph's) instead of `onTap`. A tap on a paragraph with no span is a
normal tap.

The container needs a height (the reader fills it). The package is ESM with types. It imports
`dist/vendor/foliate-js/*.js` and loads `dist/fonts/*.woff2` via `new URL(…, import.meta.url)`, so
Vite bundles everything without extra configuration. Keyboard: arrow keys, PageUp/PageDown and Space
work while the book has focus. Scrolling past the end of a section (wheel, a swipe that starts at the
end, or PageDown) goes on to the next section. Each section also ends with a "Continue reading"
button.

## Standalone page (Android WebView, iframes)

### URL

```
${server}/reader/?src=<file URL>&edition=<editionId>&start=<JSON locator>&theme=<light|sepia|dark>&fontSize=<px>&flow=<scrolled|paginated>
```

- `src` (**required**): the EPUB's URL. It may be absolute, or relative to `/reader/`, but it must be on
  the page's own origin: the page needs no sign-in, so it refuses books from anywhere else. In a browser
  that is signed in, use the edition's file (`../api/v1/files/<id>`). An app without the cookie asks for a
  link to the file first (`POST /api/v1/files/<id>/link`), which carries a key (`?k=`) for that file and an
  hour. The page sends the key as a header, so the book's address stays the same and the browser can keep it.
  Apps from before API level 2 put their session in `src` as `?t=<token>`, or pass `t` separately; that still
  works.
- `edition` (optional): echoed back as `locator.editionId` in `relocate` messages.
- `start` (optional): a JSON-encoded `Locator` (`{"cfi":"epubcfi(…)","href":"…","fraction":0.12}`) or
  a bare CFI. Opens there and shows the saved-place mark.
- `q` + `href` (optional): open a server search hit. `href` is the passage's spine href and `q` is the
  phrase or snippet. These take precedence over `start`.
- `theme` (default: follows `prefers-color-scheme`) `fontSize` (default 18) and `flow`
  (default `scrolled`).

Example: `https://carrel.example/reader/?src=https%3A%2F%2Fcarrel.example%2Fapi%2Fv1%2Ffiles%2F<fileId>%3Fk%3D<key>&edition=<editionId>&theme=dark`

The page shows only the text. The app draws its own app bar and footer
("3% of book · About 6 min left in chapter") from `relocate`.

### Versions

Every message from the reader has `v`, the version of the messages (`MESSAGES_VERSION` in
`src/standalone.ts`, now 1), and the app puts the version it knows in `v` on its commands. The page
comes from the server, so either side can be the newer one. Unknown messages, commands and fields are
ignored. Raise the version only for a change the other side would get wrong; an app that sees a
higher version than it knows asks to be updated instead of opening the book.

### Messages from the reader

They are sent as `window.ReactNativeWebView.postMessage(JSON.stringify(msg))`. Inside an iframe they
also go out as `window.parent.postMessage(msg, '*')`.

| `type` | fields |
|---|---|
| `ready` | `title`, `sectionCount`, `layout` (`reflowable`, or `fixed`: hide the settings for text; absent from an older server) |
| `toc` | `items: { label, href, level }[]` |
| `relocate` | `locator: { editionId?, cfi, href, fraction }`, `fraction`, `chapterLabel`, `chapterTitle`, `minutesLeftInChapter` (`null` when unknown, as in a fixed layout), `sectionIndex`, `sectionCount` |
| `searchResults` | `query`, `hits: { cfi, excerpt, pre, match, post, chapterLabel, href }[]` (first 300), `total`, `done: true` |
| `matchResult` | `href`, `found` (after `goToFirstMatch` or `q`/`href`) |
| `tap` | `x`, `y` (0..1). A tap on the text. Use it to toggle the app's chrome. In pages, taps near the edges turn the page instead |
| `selection` | `text`, `cfi`, `href`; `text: null` when the selection goes away |
| `readAlongSeek` | `spanIndex`. While read-along is on: a tap on a paragraph; jump the audio to that span (instead of `tap`) |
| `spanAt` | `spanIndex` (`null` if no span at or after the place), `id` (echoed). Reply to the `spanAt` command |
| `spanOnScreen` | `onScreen`, `id` (echoed). Reply to the `spanOnScreen` command |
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
| `setFlow` | `flow` (`scrolled` or `paginated`); keeps the place |
| `clearSelection` | |
| `nextSection` / `prevSection` | |
| `setSpans` | `spans: { href, para, start?, end?, startMs, endMs }[]`, `granularity: 'phrase' \| 'paragraph'` (read-along on; see Read-along above) |
| `highlight` | `spanIndex` (number, or `null` for no highlight) |
| `spokenAt` | `ms` (where the audio is, a few times a second while it plays) |
| `clearReadAlong` | (read-along off) |
| `spanAt` | optional `locator` (`{ cfi?, href?, fraction? }` or a CFI string; default: the current place), optional `id`; replies with a `spanAt` message |
| `spanOnScreen` | `spanIndex`, optional `id`; replies with a `spanOnScreen` message |

Save progress on `relocate`, debounced: `PUT /api/v1/progress/:editionId` with
`{ locator, fraction, label: chapterLabel, clientUpdatedAt }`. Reopening with that `locator` as
`start` lands on exactly the same CFI.

A page served by an older server ignores commands it doesn't know, so an app that waits for a reply needs a
short timeout.
