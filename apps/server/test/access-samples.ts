/**
 * For access.test.ts: a request for every route and a call for every agent tool, on someone's library
 * (full-library.ts; the server owner's, unless a test says otherwise), with what someone else gets for it.
 * Everything here works for the owner. A route or
 * tool without a sample fails the test, so add one along with it.
 */
import { randomUUID } from 'node:crypto';
import type { FullLibrary } from './full-library.js';

export interface RouteSample {
  path: string;
  body?: unknown;
  /** Someone else's answer. 200 = nothing of the owner's in it, and nothing of the owner's changed. */
  other: number;
  /** The owner's answer, when it isn't a success */
  owner?: number;
  /** For lists: the same with filters. The owner finds something with each, someone else nothing. */
  also?: string[];
}

const provenance = { madeBy: 'owner' };
const now = () => new Date().toISOString();

/** By method and path, without /api/v1. `token` is one of the owner's access tokens. */
export const ROUTES: Record<string, (l: FullLibrary, token: string) => RouteSample> = {
  // Lists: someone else's are empty.
  'GET /library/home': () => ({ path: '/library/home', other: 200 }),
  'GET /library/catalog': () => ({ path: '/library/catalog', other: 200 }),
  'GET /bookmarks': () => ({ path: '/bookmarks', other: 200 }),
  'GET /highlights': () => ({ path: '/highlights', other: 200 }),
  'GET /library/places': () => ({ path: '/library/places', other: 200 }),
  'GET /books': (l) => ({
    path: '/books',
    other: 200,
    also: [
      `/books?q=${l.mark}`,
      `/books?author=${l.author}`,
      `/books?shelf=${l.shelf}`,
      '/books?sort=opened&limit=1&offset=1',
      '/books?sort=author',
      '/books?sort=added',
      '/books?has=ebook,audiobook&lacks=pdf&audience=private',
      '/books?has=readalong',
    ],
  }),
  'GET /library/letters': () => ({ path: '/library/letters', other: 200 }),
  'GET /library/search-books': (l) => ({
    path: `/library/search-books?q=${l.mark}`,
    other: 200,
    also: [
      `/library/search-books?q=road&shelf=${l.shelf}`,
      '/library/search-books?q=road&whose=mine',
    ],
  }),
  'GET /authors': () => ({ path: '/authors', other: 200 }),
  'GET /series': () => ({ path: '/series', other: 200 }),
  'GET /shelves': () => ({ path: '/shelves', other: 200 }),
  'GET /views': () => ({ path: '/views', other: 200 }),
  'GET /search': (l) => ({
    path: `/search?q=${l.mark}`,
    other: 200,
    also: [
      `/search?q=road&bookId=${l.book}`,
      '/search?q=road&offset=1&limit=1',
      '/search?q=heard&transcripts=true',
      `/search?q=road&shelf=${l.shelf}`,
      '/search?q=road&whose=mine',
      '/search?q=road&has=audiobook&audience=private',
    ],
  }),
  'GET /decks': () => ({ path: '/decks', other: 200 }),
  'GET /study/summary': () => ({ path: '/study/summary', other: 200 }),
  'GET /study/cards': () => ({ path: '/study/cards', other: 200 }),
  'GET /study/stats': () => ({ path: '/study/stats', other: 200 }),
  'GET /review/next': (l) => ({
    path: '/review/next',
    other: 200,
    also: [`/review/next?deckId=${l.deck}`],
  }),
  'GET /needs-a-look': () => ({ path: '/needs-a-look', other: 200 }),
  'GET /jobs': () => ({ path: '/jobs', other: 200 }),
  'GET /trash': () => ({ path: '/trash', other: 200 }),
  'GET /settings': () => ({ path: '/settings', other: 200 }),
  'GET /access-tokens': () => ({ path: '/access-tokens', other: 200 }),
  'GET /access-tokens/activity': () => ({ path: '/access-tokens/activity', other: 200 }),
  'GET /connections': () => ({ path: '/connections', other: 200 }),
  'GET /skills.zip': () => ({ path: '/skills.zip', other: 200 }),
  'GET /me': () => ({ path: '/me', other: 200 }),
  // (These sessions are too old for it. people.test.ts does it with a new one.)
  'DELETE /me': () => ({ path: '/me', other: 403, owner: 409 }),
  'GET /auth/sign-in': () => ({ path: '/auth/sign-in', other: 200 }),
  'GET /auth/devices': () => ({ path: '/auth/devices', other: 200 }),
  'GET /events': () => ({ path: '/events', other: 200 }),

  // One thing of the owner's: as if it didn't exist.
  'GET /books/:id': (l) => ({ path: `/books/${l.book}`, other: 404 }),
  'GET /books/:id/cover': (l) => ({ path: `/books/${l.book}/cover`, other: 404 }),
  'GET /books/:id/derived': (l) => ({ path: `/books/${l.book}/derived`, other: 404 }),
  'GET /editions/:id': (l) => ({ path: `/editions/${l.ebook}`, other: 404 }),
  'GET /editions/:id/toc': (l) => ({ path: `/editions/${l.ebook}/toc`, other: 404 }),
  'GET /editions/:id/audio': (l) => ({ path: `/editions/${l.audiobook}/audio`, other: 404 }),
  'GET /editions/:id/work-file': (l) => ({
    path: `/editions/${l.audiobook}/work-file`,
    other: 404,
  }),
  'GET /editions/:id/alignment': (l) => ({
    path: `/editions/${l.audiobook}/alignment?ebook=${l.ebook}`,
    other: 404,
  }),
  'GET /editions/:id/transcript': (l) => ({
    path: `/editions/${l.audiobook}/transcript`,
    other: 404,
  }),
  'GET /files/:id': (l) => ({ path: `/files/${l.ebookFile}`, other: 404 }),
  'POST /files/:id/link': (l) => ({ path: `/files/${l.ebookFile}/link`, other: 404 }),
  'POST /editions/:id/audio/link': (l) => ({
    path: `/editions/${l.audiobook}/audio/link`,
    other: 404,
  }),
  'POST /books/:id/cover/link': (l) => ({ path: `/books/${l.book}/cover/link`, other: 404 }),
  'GET /derived/:id': (l) => ({ path: `/derived/${l.notes}`, other: 404 }),
  'GET /derived/:id/content': (l) => ({ path: `/derived/${l.notes}/content`, other: 404 }),
  'GET /decks/:id': (l) => ({ path: `/decks/${l.deck}`, other: 404 }),
  // (`null`, as for an edition nobody has opened.)
  'GET /progress/:editionId': (l) => ({ path: `/progress/${l.ebook}`, other: 200 }),

  // Changing the owner's things.
  'PATCH /books/:id': (l) => ({ path: `/books/${l.book}`, body: { title: 'Mine' }, other: 404 }),
  'DELETE /books/:id': (l) => ({ path: `/books/${l.other}`, other: 404 }),
  'POST /books/:id/merge': (l) => ({
    path: `/books/${l.book}/merge`,
    body: { bookIds: [l.other] },
    other: 404,
  }),
  'POST /books/:id/editions': (l) => ({
    path: `/books/${l.other}/editions`,
    body: { files: [{ upload: l.audio }] },
    other: 404,
  }),
  'POST /books/:id/derived': (l) => ({
    path: `/books/${l.other}/derived`,
    body: { kind: 'summary', title: 'Mine', format: 'markdown', body: 'Mine', provenance },
    other: 404,
  }),
  'PUT /books/sharing': (l) => ({
    path: '/books/sharing',
    body: { bookIds: [l.other], shared: true },
    other: 404,
  }),
  // (What came with a book goes with it, so the owner can't. sharing.test.ts has what can be.)
  'PUT /editions/:id/sharing': (l) => ({
    path: `/editions/${l.ebook}/sharing`,
    body: { shared: true },
    other: 404,
    owner: 400,
  }),
  'PUT /editions/:id/hiding': (l) => ({
    path: `/editions/${l.ebook}/hiding`,
    body: { hidden: true },
    other: 404,
    owner: 400,
  }),
  'PATCH /editions/:id': (l) => ({
    path: `/editions/${l.ebook}`,
    body: { title: 'Mine', preferred: true },
    other: 404,
  }),
  'POST /preview': (l) => ({
    path: '/preview',
    body: { operation: 'deleteEdition', input: { id: l.extra } },
    other: 404,
  }),
  'DELETE /editions/:id': (l) => ({ path: `/editions/${l.extra}`, other: 404 }),
  'DELETE /editions/:id/replaced': (l) => ({ path: `/editions/${l.extra}/replaced`, other: 404 }),
  'POST /editions/:id/separate': (l) => ({ path: `/editions/${l.extra}/separate`, other: 404 }),
  'POST /editions/:id/segments': (l) => ({
    path: `/editions/${l.audiobook}/segments`,
    body: { segments: [{ upload: l.audio }] },
    other: 404,
  }),
  // (A summary or notes is shared only on a shared book, and only others' are hidden.)
  'PUT /derived/:id/sharing': (l) => ({
    path: `/derived/${l.notes}/sharing`,
    body: { shared: true },
    other: 404,
    owner: 400,
  }),
  'PUT /derived/:id/hiding': (l) => ({
    path: `/derived/${l.notes}/hiding`,
    body: { hidden: true },
    other: 404,
    owner: 400,
  }),
  'PUT /editions/:id/alignment': (l) => ({
    path: `/editions/${l.audiobook}/alignment`,
    body: {
      ebookEditionId: l.ebook,
      granularity: 'paragraph',
      coverage: 0.5,
      spans: [{ href: 'c1.xhtml', para: 0, startMs: 0, endMs: 900 }],
      provenance,
    },
    other: 404,
  }),
  'PUT /editions/:id/transcript': (l) => ({
    path: `/editions/${l.audiobook}/transcript`,
    body: { segments: [{ startMs: 0, endMs: 900, text: 'Mine' }], provenance },
    other: 404,
  }),
  'PUT /bookmarks/:id': (l) => ({
    path: `/bookmarks/${randomUUID()}`,
    body: {
      userId: l.person,
      editionId: l.ebook,
      locator: { editionId: l.ebook },
      fraction: 0.9,
      label: 'Mine',
      name: null,
      createdAt: now(),
      changedAt: now(),
    },
    other: 409,
  }),
  'DELETE /bookmarks/:id': (l) => ({
    path: `/bookmarks/${randomUUID()}?userId=${l.person}`,
    owner: 204,
    other: 409,
  }),
  'PUT /highlights/:id': (l) => ({
    path: `/highlights/${randomUUID()}`,
    body: {
      userId: l.person,
      editionId: l.ebook,
      locator: { cfi: 'epubcfi(/6/2!/4/2,/1:0,/1:12)' },
      fraction: 0.9,
      label: 'Chapter',
      createdAt: now(),
      changedAt: now(),
      changeId: randomUUID(),
      baseVersion: null,
    },
    other: 409,
  }),
  'PUT /highlights/:id/place': (l) => ({
    path: `/highlights/${randomUUID()}/place`,
    body: { userId: l.person, editionId: l.ebook, place: null },
    owner: 404,
    other: 409,
  }),
  'DELETE /highlights/:id': (l) => ({
    path: `/highlights/${randomUUID()}?userId=${l.person}`,
    owner: 204,
    other: 409,
  }),
  'PUT /progress/:editionId': (l) => ({
    path: `/progress/${l.ebook}`,
    body: {
      locator: { editionId: l.ebook, fraction: 0.9 },
      fraction: 0.9,
      label: 'Mine',
      clientUpdatedAt: now(),
    },
    other: 404,
  }),
  'POST /derived/:id/versions': (l) => ({
    path: `/derived/${l.notes}/versions`,
    body: { format: 'markdown', body: 'Mine', provenance },
    other: 404,
  }),
  'PATCH /derived/:id': (l) => ({
    path: `/derived/${l.notes}`,
    body: { title: 'Mine' },
    other: 404,
  }),
  'DELETE /derived/:id': (l) => ({ path: `/derived/${l.notes}`, other: 404 }),
  // (The only version of the owner's notes can't be removed on its own.)
  'DELETE /derived/:id/versions/:version': (l) => ({
    path: `/derived/${l.notes}/versions/1`,
    other: 404,
    owner: 409,
  }),
  'PATCH /shelves/:id': (l) => ({
    path: `/shelves/${l.shelf}`,
    body: { name: 'Mine' },
    other: 404,
  }),
  'DELETE /shelves/:id': (l) => ({ path: `/shelves/${l.shelf}`, other: 404 }),
  'POST /shelves/:id/books': (l) => ({
    path: `/shelves/${l.shelf}/books`,
    body: { bookId: l.other },
    other: 404,
  }),
  // (Taking a book off a shelf it isn't on is fine, so these say yes and do nothing.)
  'DELETE /shelves/:id/books': (l) => ({
    path: `/shelves/${l.shelf}/books`,
    body: { bookId: l.book },
    other: 200,
  }),
  'DELETE /shelves/:id/books/:bookId': (l) => ({
    path: `/shelves/${l.shelf}/books/${l.book}`,
    other: 200,
  }),
  'POST /cards': (l) => ({
    path: '/cards',
    body: { bookId: l.other, question: 'Mine?', answer: 'Mine' },
    other: 404,
  }),
  'PATCH /cards/:id': (l) => ({
    path: `/cards/${l.card}`,
    body: { suspended: true },
    other: 404,
  }),
  'DELETE /cards/:id': (l) => ({ path: `/cards/${l.card}`, other: 404 }),
  'POST /cards/:id/restore': (l) => ({ path: `/cards/${l.card}/restore`, other: 404 }),
  'POST /review/:cardId': (l) => ({
    path: `/review/${l.card}`,
    body: { rating: 'good', durationMs: 900 },
    other: 404,
  }),
  'POST /review/undo': (l) => ({
    path: '/review/undo',
    body: { reviewId: randomUUID(), cardId: l.card },
    other: 404,
  }),
  'POST /needs-a-look/:id': (l) => ({
    path: `/needs-a-look/${l.look}`,
    body: { action: 'dismiss' },
    other: 404,
  }),
  'POST /jobs/:id/cancel': (l) => ({ path: `/jobs/${l.job}/cancel`, other: 404 }),
  'POST /trash/:id/restore': (l) => ({ path: `/trash/${l.trashed}/restore`, other: 404 }),
  'DELETE /trash/:id': (l) => ({ path: `/trash/${l.trashed}`, other: 404 }),
  'DELETE /trash': () => ({ path: '/trash', other: 200 }),
  'DELETE /auth/devices/:id': (l) => ({ path: `/auth/devices/${l.device}`, other: 404 }),
  'DELETE /access-tokens/:id': (_l, token) => ({ path: `/access-tokens/${token}`, other: 404 }),

  // Things of one's own.
  'POST /shelves': () => ({ path: '/shelves', body: { name: 'Mine' }, other: 200 }),
  'PATCH /views/:id': (l) => ({ path: `/views/${l.view}`, body: { name: 'Renamed' }, other: 404 }),
  'DELETE /views/:id': (l) => ({ path: `/views/${l.view}`, other: 404 }),
  'POST /views': () => ({
    path: '/views',
    body: { name: 'Mine', filters: {}, replace: true },
    other: 200,
  }),
  'PATCH /settings': () => ({ path: '/settings', body: { newCardsPerDay: 20 }, other: 200 }),
  'POST /uploads': () => ({ path: '/uploads?name=mine.txt', body: 'Mine', other: 200 }),
  'POST /uploads/start': () => ({
    path: '/uploads/start',
    body: { name: 'mine.m4b', sizeBytes: 5 },
    other: 200,
  }),
  'GET /uploads/:upload': (l) => ({ path: `/uploads/${l.audio}`, other: 404 }),
  // (It's here already.)
  'PUT /uploads/:upload': (l) => ({
    path: `/uploads/${l.audio}?at=0`,
    body: 'Mine',
    other: 404,
    owner: 409,
  }),
  'POST /uploads/:upload/finish': (l) => ({ path: `/uploads/${l.audio}/finish`, other: 404 }),
  'POST /access-tokens': () => ({
    path: '/access-tokens',
    body: { name: 'Mine', scope: 'read' },
    other: 200,
  }),
  'POST /auth/sign-out-others': () => ({ path: '/auth/sign-out-others', other: 200 }),
  // (Nobody here knows their password.)
  'POST /auth/password': () => ({
    path: '/auth/password',
    body: { currentPassword: 'not this one', newPassword: 'a-new-password' },
    other: 400,
    owner: 400,
  }),
  // (The server of these tests can't send email, nor turn passwords off.)
  'POST /auth/email': () => ({
    path: '/auth/email',
    body: { email: 'new@example.test' },
    other: 400,
    owner: 400,
  }),
  'POST /auth/email/confirm': () => ({
    path: '/auth/email/confirm',
    body: { request: 'x', code: '123456' },
    other: 400,
    owner: 400,
  }),
  'PUT /auth/passwords': () => ({ path: '/auth/passwords', body: { on: true }, other: 403 }),
  'POST /auth/logout': () => ({ path: '/auth/logout', other: 200 }),
  // (Which app is asking can't be looked up here, so this isn't a valid request for anyone.)
  'GET /oauth/request': () => ({ path: '/oauth/request?request=eA', other: 400, owner: 400 }),
  'POST /oauth/request': () => ({
    path: '/oauth/request',
    body: { request: 'eA', approve: false },
    other: 400,
    owner: 400,
  }),

  'POST /books': (l) => ({ path: '/books', body: { files: [l.audio] }, other: 404 }),
  'POST /auth/device-code': () => ({ path: '/auth/device-code', other: 200 }),
  'POST /auth/help-seen': () => ({ path: '/auth/help-seen', other: 200 }),

  // About the server: only for whoever runs it.
  'PUT /people/:id/ask-carrel': (l) => ({
    path: `/people/${l.person}/ask-carrel`,
    body: { allowed: true },
    other: 403,
    owner: 404,
  }),
  'GET /people': () => ({ path: '/people', other: 403 }),
  // (Whoever runs it stays, and has no need of the others. people.test.ts does these to someone else.)
  'DELETE /people/:id': (l) => ({ path: `/people/${l.person}`, other: 403, owner: 409 }),
  'POST /people/:id/restore': (l) => ({ path: `/people/${l.person}/restore`, other: 403 }),
  'POST /people/:id/sign-in-link': (l) => ({
    path: `/people/${l.person}/sign-in-link`,
    other: 403,
    owner: 400,
  }),
  'POST /invitations': (l) => ({
    path: '/invitations',
    body: { name: 'Queequeg', email: `${l.mark.toLowerCase()}@example.test` },
    other: 403,
  }),
  'DELETE /invitations/:id': (l) => ({ path: `/invitations/${l.invitation}`, other: 403 }),
  'GET /sources': () => ({ path: '/sources', other: 403 }),
  'GET /sources/browse': () => ({ path: '/sources/browse', other: 403 }),
  'POST /sources': (l) => ({ path: '/sources', body: { path: `${l.mark} new` }, other: 403 }),
  'POST /sources/scan': () => ({ path: '/sources/scan', other: 403 }),
  'DELETE /sources/:id': (l) => ({ path: `/sources/${l.source}`, other: 403 }),
  'GET /storage': () => ({ path: '/storage', other: 403 }),
  'GET /backups': () => ({ path: '/backups', other: 403 }),
  'POST /backups': () => ({ path: '/backups', other: 403 }),
  'GET /backups/:id/download': (l) => ({ path: `/backups/${l.backup}/download`, other: 403 }),

  // Ask Carrel, on a server without it (with it: own-agent.test.ts).
  'GET /agent': () => ({ path: '/agent', other: 200 }),
  'PUT /agent': () => ({ path: '/agent', body: { on: true }, other: 403, owner: 404 }),
  'GET /agent/threads': () => ({ path: '/agent/threads', other: 403, owner: 404 }),
  'GET /agent/threads/:id/state': (l) => ({
    path: `/agent/threads/${l.book}/state`,
    other: 403,
    owner: 404,
  }),
  'GET /agent/threads/:id/runs': (l) => ({
    path: `/agent/threads/${l.book}/runs?status=running`,
    other: 403,
    owner: 404,
  }),
  'POST /agent/threads/:id/runs/stream': (l) => ({
    path: `/agent/threads/${l.book}/runs/stream`,
    body: { input: { messages: [{ content: 'Hello' }] } },
    other: 403,
    owner: 404,
  }),
  'GET /agent/threads/:id/runs/:run/stream': (l) => ({
    path: `/agent/threads/${l.book}/runs/${l.book}/stream`,
    other: 403,
    owner: 404,
  }),
  'POST /agent/threads/:id/stop': (l) => ({
    path: `/agent/threads/${l.book}/stop`,
    body: {},
    other: 403,
    owner: 404,
  }),
  'DELETE /agent/threads/:id': (l) => ({
    path: `/agent/threads/${l.book}`,
    other: 403,
    owner: 404,
  }),

  // Problem reports: anyone sends one, only whoever runs the server reads them.
  'POST /reports': () => ({
    path: '/reports',
    body: { text: 'It stops.', page: 'Reader', system: 'Firefox on Linux', appVersion: '1.0.0' },
    other: 200,
  }),
  'GET /reports': () => ({ path: '/reports', other: 403 }),
  'PATCH /reports/:id': (l) => ({ path: `/reports/${l.report}`, body: { done: true }, other: 403 }),
  'DELETE /reports/:id': (l) => ({ path: `/reports/${l.report}`, other: 403 }),
  'GET /reports/:id/screenshot': (l) => ({ path: `/reports/${l.report}/screenshot`, other: 403 }),
};

export interface ToolSample {
  args: Record<string, unknown>;
  /** What someone else gets: an answer without anything of the owner's, or an error */
  other: 'nothing' | 'error';
  /** Whose it is gets an error too: their library has nothing it can be done with (another test does it) */
  own?: 'error';
  /** Only for whoever runs the server, who reads there what others wrote */
  server?: true;
}

/** Every tool with something for each of the things it does. */
const TOOLS: Record<string, (l: FullLibrary) => ToolSample | ToolSample[]> = {
  library_overview: () =>
    ['overview', 'authors', 'shelves', 'decks'].map((show) => ({
      args: { show },
      other: 'nothing',
    })),
  search_library: (l) => [
    { args: { query: 'road', book_id: l.book }, other: 'nothing' },
    { args: { query: l.mark, books_only: true }, other: 'nothing' },
    // (Not all of it, since the answer repeats what isn’t there.)
    { args: { titles: [l.mark.slice(0, -1)] }, other: 'nothing' },
  ],
  get_book: (l) => ({ args: { book_id: l.book }, other: 'error' }),
  read_text: (l) => [
    { args: { book_id: l.book, chapter: 1 }, other: 'error' },
    { args: { book_id: l.book, edition_id: l.audiobook }, other: 'error' },
  ],
  get_study_material: (l) => [
    { args: { item_id: l.notes }, other: 'error' },
    { args: { book_id: l.book }, other: 'error' },
  ],
  get_download_links: (l) => ({ args: { edition_id: l.ebook }, other: 'error' }),
  job_status: (l) => ({ args: { job_id: l.job }, other: 'error' }),
  find_read_operation: () => [
    { args: { about: 'series' }, other: 'nothing' },
    { args: { about: 'a dictionary' }, other: 'nothing' },
  ],
  // (Every operation it can run: api-reads.test.ts.)
  run_read_operation: (l) => [
    { args: { operation: 'listSeries' }, other: 'nothing' },
    { args: { operation: 'listBookmarks' }, other: 'nothing' },
    { args: { operation: 'listHighlights' }, other: 'nothing' },
    {
      args: { operation: 'listBooks', arguments: { has: 'ebook', audience: 'private' } },
      other: 'nothing',
    },
    {
      args: { operation: 'listBooks', arguments: { has: 'ebook', shelf_id: l.shelf } },
      other: 'nothing',
    },
    {
      args: { operation: 'getReadingProgress', arguments: { edition_id: l.ebook } },
      other: 'error',
    },
    { args: { operation: 'getEdition', arguments: { edition_id: l.ebook } }, other: 'error' },
    { args: { operation: 'getStudyStats' }, other: 'nothing' },
    { args: { operation: 'getStudySummary' }, other: 'nothing' },
    { args: { operation: 'listJobs' }, other: 'nothing' },
    { args: { operation: 'listProblemReports' }, other: 'error', server: true },
  ],

  add_cards: (l) => ({
    args: { book_id: l.book, cards: [{ question: 'Mine?', answer: 'Mine' }] },
    other: 'error',
  }),
  update_card: (l) => ({ args: { card_id: l.card, answer: 'Mine' }, other: 'error' }),
  add_to_shelf: (l) => [
    { args: { shelf_id: l.shelf, book_ids: [l.other] }, other: 'error' },
    { args: { new_shelf: 'Mine' }, other: 'nothing' },
    { args: { new_shelf: 'Mine', book_ids: [l.other] }, other: 'error' },
  ],
  change_shelf: (l) => [
    { args: { shelf_id: l.shelf, name: 'Mine' }, other: 'error' },
    { args: { shelf_id: l.shelf, remove_book_ids: [l.book] }, other: 'error' },
  ],
  save_notes: (l) => [
    {
      args: { book_id: l.book, kind: 'summary', title: 'Mine', markdown: 'Mine' },
      other: 'error',
    },
    { args: { item_id: l.notes, markdown: 'Mine' }, other: 'error' },
  ],
  update_details: (l) => [
    { args: { book_id: l.book, title: 'Mine' }, other: 'error' },
    { args: { edition_id: l.ebook, title: 'Mine' }, other: 'error' },
  ],
  move_files: (l) => [
    { args: { book_id: l.book, from_book_ids: [l.other], as: 'companion' }, other: 'error' },
    { args: { edition_id: l.extra }, other: 'error' },
  ],
  // (The link is their own; what it takes is checked when it's used.)
  create_upload_link: () => ({ args: {}, other: 'nothing' }),
  add_book: (l) => [
    { args: { files: [{ upload_id: l.audio }], origin: 'user_file' }, other: 'error' },
    {
      args: { book_id: l.other, files: [{ upload_id: l.audio }], origin: 'made' },
      other: 'error',
    },
  ],
  add_chapter_audio: (l) => ({
    args: { edition_id: l.audiobook, chapters: [{ upload_id: l.audio }] },
    other: 'error',
  }),
  add_transcript_or_read_along: (l) => [
    {
      args: { kind: 'transcript', audiobook_edition_id: l.audiobook, upload_id: l.lines },
      other: 'error',
    },
    {
      args: {
        kind: 'read_along',
        audiobook_edition_id: l.audiobook,
        ebook_edition_id: l.ebook,
        upload_id: l.spans,
      },
      other: 'error',
    },
  ],
  list_upkeep: () => [
    { args: { show: 'trash' }, other: 'nothing' },
    { args: { show: 'needs_a_look' }, other: 'nothing' },
  ],
  move_to_trash: (l) => [
    { args: { book_ids: [l.other] }, other: 'error' },
    { args: { book_ids: [l.trashed], restore: true }, other: 'error' },
  ],
  delete_for_good: (l) => [
    { args: { what: 'books', book_ids: [l.trashed] }, other: 'error' },
    { args: { what: 'edition', edition_id: l.extra }, other: 'error' },
    { args: { what: 'replaced_audio', edition_id: l.audiobook }, other: 'error' },
    { args: { what: 'shelf', shelf_id: l.shelf }, other: 'error' },
  ],
  set_sharing: (l) => [
    { args: { book_ids: [l.book], shared: true }, other: 'error' },
    // (Nobody else added anything. sharing.test.ts has files that people added.)
    { args: { edition_id: l.extra, shared: true }, other: 'error', own: 'error' },
    // (On a book that only they see. share-guides.test.ts shares some.)
    { args: { item_id: l.notes, shared: true }, other: 'error', own: 'error' },
  ],
  settle_needs_a_look: (l) => ({ args: { item_id: l.look }, other: 'error' }),
  stop_job: (l) => ({ args: { job_id: l.job }, other: 'error' }),
  run_server_job: () => [
    { args: { job: 'scan' }, other: 'error' },
    { args: { job: 'backup' }, other: 'error' },
  ],
};

export const SAMPLED_TOOLS = Object.keys(TOOLS);
/** `what` tells one from the other. */
export const samplesOf = (tool: string, l: FullLibrary): (ToolSample & { what: string })[] =>
  [TOOLS[tool]!(l)].flat().map((s) => ({ ...s, what: `${tool} ${JSON.stringify(s.args)}` }));
