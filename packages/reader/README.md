# @carrel/reader

Carrel's reader. EPUBs are built on [foliate-js](https://github.com/johnfactotum/foliate-js) (vendored, MIT,
see `vendor/foliate-js/README-VENDOR.md`). It ships in three forms:

1. **A library** (`createReader`) with no framework dependency, used directly by the web app.
2. **A standalone page**, `dist/reader.html` (also copied to `dist/index.html`). The server serves it at
   `/reader/` for the Android WebView. It also works in an iframe or a plain browser.
3. **The same page inside the Android app**, `dist/phone/`, for books on the phone. See
   [The page in the app](#the-page-in-the-app).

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

**PDFs** have a reader of their own (`src/pdf/`), on the core of [PDF.js](https://mozilla.github.io/pdf.js/)
(Apache-2.0). It is only loaded when a PDF is opened, by the web app (`@carrel/reader/pdf`) and by the
standalone page (`format=pdf`):

- The pages scroll as one column. Only those near the screen exist: they are drawn when they come near and
  removed when they are far. When zoomed in, a second canvas shows the part on the screen sharply. It is let go
  when its page leaves the screen.
- Memory is limited, most of all on phones (a touch screen, or less than 4 GB): two pixels for one of CSS, at
  most 4 million pixels for any canvas (elsewhere three, 8 million, and 16 million for the sharp part), and
  pictures of more than 12 million pixels are made smaller. That is enough for a page of A4 scanned at 300 dots
  per inch. A picture of more than 40 million is left out: the page says so and offers the download
  (`onDownload`; the standalone page posts `download`). PDF.js keeps all of the file it was given, so after
  24 MB (elsewhere 256 MB) the document is closed and opened again while the pages stay on the screen.
- The file is read in pieces with Range requests: the first and last 128 KB, and then what the pages on the
  screen need. A server without ranges sends the whole file, which works up to 32 MB on a phone and 256 MB
  elsewhere. Larger ones are `too-large`.
- Browsers can't lay out more than some 15 million pixels, so a very long book can't be zoomed in as far, and one
  of more than 20,000 pages is `too-large`.
- `node scripts/build-pdfjs.mjs` (part of the build) puts PDF.js's worker, character maps, fonts and decoders into
  `dist/pdfjs-<version>/`, which the server keeps in the browser's cache for good. It changes the worker in a
  few places, so that opening a long book doesn't read every page's entry first, that a contents list ends
  after 5,000 entries and 12 levels, and that a page hears of a picture that was left out, and stops the build when
  a new version of PDF.js no longer has those places. Then look at them again, and raise the number after the
  version in `src/pdf/assets.ts` when the changes themselves change.
- Nothing in a PDF runs: scripts, forms, attachments and launch actions are ignored. Links go to a page, or
  open a web or mail address after a tap. Only the worker may compile WebAssembly (`cspFor` in
  `apps/server/src/api/csp.ts`).
- In the dark theme the paper turns dark and the ink light. Pictures are only dimmed, unless
  `pictures` is `invert`; a page that is mostly one picture counts as a scan and is dimmed as a whole.
- A place is a locator with `href: '#page=12&y=0.25'` (the page from 1, and how far down it) and `fraction`. See
  `src/pdf/place.ts`. It changes when the person scrolls or goes somewhere, not by zooming or another fit.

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
Wonderland*; both are downloaded once into `~/.cache/carrel/test-books/`. `fixed.test.mjs`, `hostile.test.mjs` and `loading.test.mjs` make their own books, and
`pdf.test.mjs` and `pdf-loading.test.mjs` their own PDFs (`make-pdf.mjs`). `phone.test.mjs` makes both.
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
  onSelect(sel) {},                         // { text, cfi, href, at?, highlight? } once a selection settles or moves
                                            // on the screen, null when it goes away (see Highlights below)
  onHighlight(id) {},                       // a tap on a highlight
})

await reader.ready
await reader.goTo(locatorOrHrefOrCfi)                 // TOC hrefs, server spine hrefs, { href, para }, CFIs, { fraction }
await reader.goTo(hit.cfi, { highlight: true })       // open a search hit, with the hit mark
for await (const hit of reader.search('call me ishmael')) {
  // { cfi, excerpt, pre, match, post, chapterLabel, href }
}
await reader.goToFirstMatch(passage.href, passage.snippet)  // server search hit (section href + phrase; <mark> ok)
await reader.highlightPhrase('quoted phrase')                // mark a phrase in the current section, don't move
reader.clearHighlights()
reader.setBookmarks([{ id, cfi }])                    // onBookmarks(here) then says which are on the page
reader.setHighlights([{ id, cfi, color: 'pink', note: true }])  // all of them: the last is on top
reader.setTheme('dark')
reader.setFontSize(20)
reader.setFlow('paginated')                           // keeps the place
reader.clearSelection()
await reader.nextSection(); await reader.prevSection()
await reader.scroll(1, 'page')                        // or 'line'; keyboard: wire PageDown/Space/arrows to this
await reader.step(1)                                  // the same for a button: every press counts
await reader.turn('right')                            // paginated: to the page on that side; for left and right arrow keys
reader.location; reader.toc
reader.destroy()
```

### PDFs

```ts
import { createPdfReader, pdfKey } from '@carrel/reader/pdf'    // import() it: it is large

const reader = createPdfReader(containerEl, {
  bookUrl: edition.files[0].url,
  assetsUrl: '/reader/',                    // where dist/ is served
  start: progress?.locator,                 // or a promise of it: the file is fetched meanwhile
  theme: 'dark', pictures: 'keep',          // or 'invert'
  fit: 'width',                             // or 'page'; omitted: the width, up to 900px
  onRelocate(e) {},                         // as above, with e.page, e.pageCount and e.moved, and no cfi. Not before the start is
                                            // shown. Save the place only when e.moved: opening and zooming aren't reading
  onMove(e) {},                             // the same at every scroll event, for a host that can't call flush()
  onToc(items) {},                          // [{ label, href, level, page? }], again when the pages are known
  onZoom({ fit, zoom, percent }) {}, onTap({ x, y }) {}, onReady({ pageCount }) {},
  onFollow(from, hit) {},                   // a link in the PDF or a search hit (on page `hit`) was followed: offer the way back
  onError(e) {},                            // e.problem: password, damaged, missing, connection, signed-out, too-large, failed
  renewUrl: async () => newUrl,             // when the address has run out
})
await reader.goTo('#page=12'); await reader.goToPage(12)
for await (const hit of reader.search('ishmael', signal)) await reader.goTo(hit.href, { highlight: true })
reader.hasText                              // false when a search found no text in the whole PDF (a scan)
reader.setFit('page'); reader.zoomBy(1.25); reader.setTheme('sepia'); reader.setPictures('invert')
reader.flush()                              // before saving when they leave: tells a move that wasn't told yet
reader.setBookmarks([{ id, href }])         // onBookmarks(here): those on the page being read
reader.setHighlights([{ id, page, areas, color, note }])  // as for an EPUB, with onSelect(e) and onHighlight(id): see Highlights
pdfKey(reader, keyboardEvent)               // true when the key was for the reader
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
- `edition` (optional): echoed back as `locator.editionId` in `relocate` messages.
- `start` (optional): a JSON-encoded `Locator` (`{"cfi":"epubcfi(…)","href":"…","fraction":0.12}`) or
  a bare CFI. Opens there and shows the saved-place mark.
- `q` + `href` (optional): open a server search hit. `href` is the passage's spine href and `q` is the
  phrase or snippet. These take precedence over `start`.
- `format=pdf`: `src` is a PDF. Then `fit` (`width` or `page`) and `pictures` (`keep` or `invert`) apply, and
  `fontSize`, `flow` and `q` don't. A server from before API level 13 doesn't know it.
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

### Highlights

A selection says all that a highlight needs, except in a fixed layout:

```js
{
  text, cfi, href,                    // the text (5,000 characters at most), and where it begins
  at: { top, bottom, right },         // the lines of it that can be seen, 0..1; absent when none can
  highlight: {
    locator: { cfi },                 // all of it, as a range
    before, after,                    // some 50 characters on both sides
    fraction, label,                  // how far into the book, and the chapter
  },
}
```

`setHighlights` draws them in the colours of `@carrel/ui-tokens`, with a sign in the margin where there is a note.

In a PDF the place is `locator: { page, areas: [{ x, y, width, height }] }`, about one area for each line, in parts of the
page as it is shown (0..1 from its top left). There is no `cfi` or `href`, and `label` is the page. A highlight is on one page:
of a selection over more pages, `text`, `at` and `highlight` are the part on the first. A page without text has nothing to
select.

`findHighlights([{ id, text, before, after, fraction }])` looks through the whole book for highlights that were made in
another file of it. It answers with `[{ id, place }]`: `place` is `{ locator, fraction, label }`, or `null` when the text
isn't there. It fails when it couldn't look everywhere. Only letters and digits are compared, so an EPUB and a PDF of the
same book match. The text has to be in one section, or on one page of a PDF. Between equal passages the words around them
decide, then the nearest.

Page edges and, while reading along, sentences come before a highlight: a tap there does what it always does.

### Messages from the reader

They are sent as `window.ReactNativeWebView.postMessage(JSON.stringify(msg))`. Inside an iframe they
also go out as `window.parent.postMessage(msg, '*')`.

| `type` | fields |
|---|---|
| `ready` | `title`, `sectionCount`, `layout` (`reflowable`, or `fixed`: hide the settings for text; absent from an older server), `step: true` (the page takes `step`) |
| `toc` | `items: { label, href, level }[]` |
| `relocate` | `locator: { editionId?, cfi, href, fraction }`, `fraction`, `chapterLabel`, `chapterTitle`, `minutesLeftInChapter` (`null` when unknown, as in a fixed layout), `sectionIndex`, `sectionCount`, `moved` (see below; absent from an older server) |
| `searchResults` | `query`, `hits: { cfi, excerpt, pre, match, post, chapterLabel, href }[]` (the first 300 until now), `total`, `done` (`false` while it is still searching; then more of these follow) |
| `matchResult` | `href`, `found` (after `goToFirstMatch` or `q`/`href`) |
| `tap` | `x`, `y` (0..1). A tap on the text. Use it to toggle the app's chrome. In pages, taps near the edges turn the page instead |
| `selection` | `text`, `cfi`, `href`, `at`, `highlight` (see Highlights; the last two are absent from an older server); `text: null` when the selection goes away |
| `highlightTap` | `id`. A tap on a highlight (instead of `tap`) |
| `highlightsFound` | `found: { id, place }[]`. Reply to `findHighlights`. It doesn't come when the reader couldn't look everywhere |
| `readAlongSeek` | `spanIndex`. While read-along is on: a tap on a paragraph; jump the audio to that span (instead of `tap`) |
| `spanAt` | `spanIndex` (`null` if no span at or after the place), `id` (echoed). Reply to the `spanAt` command |
| `spanOnScreen` | `onScreen`, `id` (echoed). Reply to the `spanOnScreen` command |
| `error` | `message` |

For a PDF, `ready` has `layout: 'pdf'`, `pageCount` and no `title`, `toc` items have `page`, `relocate` has `page` and
`pageCount` and no `cfi`, `error` has `problem` (see above), `tap` and `highlightTap` are the same, `selection` is as
under Highlights, `ready` has `search: true` (the page takes `search`; an older server's doesn't), `searchResults` has hits
without a `cfi` and with the page as `chapterLabel`, and `noText: true` when there is no text in the whole PDF, and there are:

| `type` | fields |
|---|---|
| `move` | As `relocate`, at every scroll event. Only remember it, to save it when the page is closed |
| `zoom` | `fit`, `zoom` (1 is fitted), `percent` |
| `follow` | `page`, `href`: where the reader was when they followed a link in the PDF or a search hit. `hit`: the page of the hit |
| `download` | They asked for the file itself, because a picture in it is too large to show |
| `renewLink` | The link to the file has run out. Answer with `setSrc` |
| `bookmarks` | `here`: the ids of the bookmarks on the page, in the order given. After `setBookmarks`, and when a move changes them |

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
| `setBookmarks` | `bookmarks: { id, cfi?, href? }[]` (the locator of each); replies with `bookmarks` messages |
| `setHighlights` | `highlights: { id, cfi, color, note }[]`, in a PDF `{ id, page, areas, color, note }[]`: all there are in the book |
| `findHighlights` | `passages: { id, text, before, after, fraction }[]` (see Highlights); replies with `highlightsFound` |
| `flush` | (before leaving: a scroll that wasn't told yet comes as a `relocate`) |
| `nextSection` / `prevSection` | |
| `step` | `dir: 1 \| -1` (a screen or a page on or back; one asked for while the page moves follows it) |
| `setSpans` | `spans: { href, para, start?, end?, startMs, endMs }[]`, `granularity: 'phrase' \| 'paragraph'` (read-along on; see Read-along above) |
| `highlight` | `spanIndex` (number, or `null` for no highlight) |
| `spokenAt` | `ms` (where the audio is, a few times a second while it plays) |
| `clearReadAlong` | (read-along off) |
| `spanAt` | optional `locator` (`{ cfi?, href?, fraction? }` or a CFI string; default: the current place), optional `id`; replies with a `spanAt` message |
| `spanOnScreen` | `spanIndex`, optional `id`; replies with a `spanOnScreen` message |

For a PDF: `goTo` (with `href`, `locator` or `target`, and `highlight: true` for the `href` of a search hit), `search`,
`clearSearch`, `setTheme`, `clearSelection`, `setHighlights`, `findHighlights`, `setBookmarks` (a
bookmark is on the page when the page of its `href` is the one being read, `page` in `relocate`; so save one
with that page: `#page=<page>` if the locator's `href` names another), and

| `type` | fields |
|---|---|
| `goToPage` | `page`, from 1 |
| `setFit` | `fit` (`width` or `page`) |
| `zoomBy` | `factor` |
| `setPictures` | `pictures` (`keep` or `invert`) |
| `setSrc` | `src`: a new link to the file. Without it: there is none, and the reader says it can't go on |

Save progress on a `relocate` with `moved: true`, debounced: `PUT /api/v1/progress/:editionId` with
`{ locator, fraction, label: chapterLabel, clientUpdatedAt }`, where `clientUpdatedAt` is the time of the move.
`moved` is false when the book was only opened, a search hit is shown or the page is laid out again: that isn't
reading, and saving it could undo what was read on another device. Reopening with that `locator` as
`start` lands on exactly the same CFI.

A page served by an older server ignores commands it doesn't know, so an app that waits for a reply needs a
short timeout.

## The page in the app

For a book that is on the phone, the Android app shows its own copy of the page. The page then always fits the
app, whatever version the server is, and needs no connection. `scripts/build-phone.mjs` (part of the build) makes
`dist/phone/`:

- `reader.html`: the page in one file, with its scripts, styles and fonts.
- `pdfjs.bin`: PDF.js's worker, character maps, fonts and decoders, one after the other. The page knows where each
  part is, and asks for one when a PDF needs it.

Both go out with the app's JavaScript, so an update over the air can change them. Messages, commands and the
parameters in the address are those of the standalone page, plus `size` (the book's size in bytes) and `src=book`.
The address is `https://reader.carrel.invalid/reader/`. Nothing is there, and nobody can own a `.invalid` name.

The page can't open files. It asks the app for bytes, and the app answers:

| | |
|---|---|
| Page to app | `{ type: 'readFile', id, file, begin, end }`, where `file` is `book` or `pdfjs` |
| App to page | `window.carrelPhone.receive({ id, data })` with the bytes in base64, or `{ id, failed: true }` |

**A book is untrusted, so keep it this way:**

- The app only knows those two names. It gives out the book that is open and the parts of PDF.js, whatever is
  asked. No path, name or address of a file is ever part of the question. Never add one.
- The WebView has no access to files: don't turn on `allowFileAccess`, `allowFileAccessFromFileURLs` or
  `allowUniversalAccessFromFileURLs`.
- The page's content policy allows one script, by its hash, and no address on the network. The frames that show
  the chapters inherit it, so a script in a book doesn't run and nothing in a book can call home.
- The page has no session, no key and no link to the server. Its address belongs to no server, so there are no
  cookies either.

`test/phone.test.mjs` opens an EPUB, a PDF and a hostile book this way, and checks what happens when the app
answers with an error or too few bytes.
