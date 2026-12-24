import { z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import {
  API_LEVEL_HEADER,
  ApiErrorBody,
  AudioResponse,
  AuthorsResponse,
  BookDetail,
  BookLettersQuery,
  BookLettersResponse,
  BooksQuery,
  BooksResponse,
  BrowseQuery,
  BrowseResponse,
  Card,
  CreateCardRequest,
  CreateShelfRequest,
  PatchShelfRequest,
  CreateSourceRequest,
  DeckResponse,
  DecksResponse,
  Edition,
  EditionWorkFile,
  Job,
  JobsQuery,
  JobsResponse,
  LibraryCatalog,
  LibraryPlacesResponse,
  LibraryHome,
  NeedsLookActionRequest,
  NeedsLookResponse,
  NotAgreedBody,
  OkResponse,
  PatchBookRequest,
  PatchCardRequest,
  PatchSettingsRequest,
  Progress,
  PutProgressRequest,
  ReviewNextQuery,
  ReviewNextResponse,
  ReviewRequest,
  ReviewResponse,
  ScanRequest,
  ScanResponse,
  SearchQuery,
  SearchBooksQuery,
  SearchResult,
  SeriesResponse,
  Settings,
  Shelf,
  ShelfBookRequest,
  AddToShelfRequest,
  ShelvesResponse,
  SavedView,
  SaveViewRequest,
  RenameViewRequest,
  ViewsResponse,
  Source,
  SourcesResponse,
  StudyStats,
  StudySummary,
  TocResponse,
  UndoRequest,
  UndoResponse,
  parseApiLevel,
} from '@carrel/shared';
import {
  IN_APP,
  OWNER,
  OWNER_WRITE,
  READ,
  READ_MEDIA,
  route,
  WRITE,
  WRITE_AGREED,
} from './needs.js';
import {
  bodyOf,
  errors,
  IdParam,
  json,
  markOf,
  newRouter,
  optionalBodyOf,
  ctxOf,
  type AppEnv,
} from './common.js';
import { hasTag } from './send-file.js';
import {
  bookDetail,
  bookLetters,
  editionToc,
  getEdition,
  libraryHome,
  libraryPlaces,
  listBooks,
} from '../services/books.js';
import {
  addToShelf,
  createShelf,
  deleteShelf,
  renameShelf,
  listAuthors,
  listNeedsLook,
  listSeries,
  shelvesForApp,
  patchBook,
  removeFromShelf,
  resolveNeedsLook,
} from '../services/catalog.js';
import { catalogTag, libraryCatalog } from '../services/library-catalog.js';
import { getProgress, putProgress } from '../services/progress.js';
import { audioManifest, workFile } from '../services/work-file.js';
import { trashBook } from '../services/trash.js';
import { cancelLibraryJob } from '../services/library-jobs.js';
import { search, searchBooks } from '../services/search.js';
import {
  addSource,
  browse,
  deleteSource,
  listJobs,
  listSources,
  requestScan,
} from '../services/sources.js';
import { getSettings, patchSettings } from '../services/settings.js';
import { deleteView, listViews, renameView, saveView } from '../services/views.js';
import {
  createCard,
  deleteCard,
  getDeck,
  listDecks,
  patchCard,
  reviewCard,
  reviewNext,
  studyStats,
  studySummary,
  undoLastReview,
  undoReview,
} from '../services/study.js';

const ok = { ok: true as const };
const EditionParam = z.object({ editionId: z.string().uuid().toLowerCase() });
const CardParam = z.object({ cardId: z.string().uuid().toLowerCase() });
const ShelfBookParam = z.object({
  id: z.string().uuid().toLowerCase(),
  bookId: z.string().uuid().toLowerCase(),
});

export function apiRoutes() {
  const r = newRouter();

  // ---------------------------------------------------------------- Library
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/library/home',
      operationId: 'getLibraryHome',
      summary: 'Get books in progress, recent books and library totals',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      responses: { 200: json(LibraryHome), ...errors },
    }),
    async (c) => c.json(await libraryHome(ctxOf(c)), 200),
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/library/catalog',
      operationId: 'getLibraryCatalog',
      summary: 'Get every book and shelf at once, to keep a copy',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      description:
        'All books and shelves this person sees, as of one moment. What isn’t in it isn’t there for them any more. ' +
        'Reading places aren’t part of it. Send the `ETag` of the last answer as `If-None-Match`: when nothing ' +
        'changed, the answer is a 304 without content.',
      responses: {
        200: json(LibraryCatalog),
        304: { description: 'Nothing changed' },
        401: errors[401],
      },
    }),
    async (c) => {
      const catalog = await libraryCatalog(ctxOf(c));
      const tag = catalogTag(catalog);
      c.header('ETag', tag);
      // (It's one person's. A copy may be kept, and is asked about every time.)
      c.header('Cache-Control', 'private, no-cache');
      if (hasTag(c.req.header('if-none-match'), tag)) return c.body(null, 304);
      return c.json(catalog, 200);
    },
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/library/places',
      operationId: 'listLibraryPlaces',
      summary: 'Get where this person was last in each book',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      description:
        'Their own places, in the books they see now, the last opened first. It goes with the catalog, to fill lists: ' +
        'to open a book, ask for the place in its edition.',
      responses: { 200: json(LibraryPlacesResponse), ...errors },
    }),
    async (c) => c.json({ items: await libraryPlaces(ctxOf(c)) }, 200),
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/books',
      operationId: 'listBooks',
      summary: 'List and filter books in the library',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      request: { query: BooksQuery },
      responses: { 200: json(BooksResponse), ...errors },
    }),
    async (c) => c.json(await listBooks(ctxOf(c), c.req.valid('query')), 200),
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/library/letters',
      operationId: 'listLibraryLetters',
      summary: 'Get letter offsets for the book list',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      request: { query: BookLettersQuery },
      responses: { 200: json(BookLettersResponse), ...errors },
    }),
    async (c) => c.json(await bookLetters(ctxOf(c), c.req.valid('query')), 200),
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/books/{id}',
      operationId: 'getBook',
      summary: 'Get a book with its editions, reading places and study material',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      request: { params: IdParam },
      responses: { 200: json(BookDetail), ...errors },
    }),
    async (c) => c.json(await bookDetail(ctxOf(c), c.req.valid('param').id), 200),
  );

  r.openapi(
    route(IN_APP, {
      method: 'patch',
      path: '/books/{id}',
      operationId: 'updateBook',
      summary: 'Edit a book’s details',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['library'],
      request: { params: IdParam, ...bodyOf(PatchBookRequest) },
      responses: { 200: json(BookDetail), ...errors },
    }),
    async (c) =>
      c.json(await patchBook(ctxOf(c), c.req.valid('param').id, c.req.valid('json')), 200),
  );

  r.openapi(
    route(WRITE_AGREED, {
      method: 'delete',
      path: '/books/{id}',
      operationId: 'trashBook',
      summary: 'Move a book to the trash',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['library'],
      description:
        'Moves the book to the trash (since data safety; it used to delete at once). Restore it with POST /trash/{id}/restore. 409 `job_in_progress` while a job runs for the book. 409 `not_agreed` or `changed` when the person has to agree first, with what it does now and its mark in `error.preview`.',
      request: { params: IdParam },
      responses: {
        200: json(OkResponse),
        409: json(NotAgreedBody, 'Conflict'),
        ...errors,
      },
    }),
    async (c) => {
      await trashBook(ctxOf(c), c.req.valid('param').id, { mark: markOf(c) });
      return c.json(ok, 200);
    },
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/authors',
      operationId: 'listAuthors',
      summary: 'List authors and their book counts',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      responses: { 200: json(AuthorsResponse), ...errors },
    }),
    async (c) => c.json({ items: await listAuthors(ctxOf(c)) }, 200),
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/series',
      operationId: 'listSeries',
      summary: 'List series and their book counts',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      responses: { 200: json(SeriesResponse), ...errors },
    }),
    async (c) => c.json({ items: await listSeries(ctxOf(c)) }, 200),
  );

  // ---------------------------------------------------------------- Shelves
  // An app from before shared shelves isn't told of any, but opens one from a link (carrel://books?shelf=…). It would
  // say that it's the person's own, so it can't rename or delete it for everyone.
  const shelvesOfApp = (c: Context<AppEnv>) => ({
    onlyOwn: (parseApiLevel(c.req.header(API_LEVEL_HEADER)) ?? 0) < 12,
  });
  const cannotChangeShelf = json(
    ApiErrorBody,
    'A shared shelf can be changed by its creator or the person who runs the server, at API level 12 or later (`forbidden`).',
  );
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/shelves',
      operationId: 'listShelves',
      summary: 'List personal and shared shelves',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['shelves'],
      description:
        'The person’s own shelves, which only they see (`items`), and those of the shared library, which ' +
        'everyone on this server sees (`shared`). Only shared books show and count on a shared shelf.',
      responses: { 200: json(ShelvesResponse), ...errors },
    }),
    async (c) => c.json(await shelvesForApp(ctxOf(c)), 200),
  );
  r.openapi(
    route(WRITE, {
      method: 'post',
      path: '/shelves',
      operationId: 'createShelf',
      summary: 'Create a personal or shared shelf',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['shelves'],
      description: 'Make a shelf of one’s own or, with `shared`, one of the shared library.',
      request: bodyOf(CreateShelfRequest),
      responses: { 200: json(Shelf), ...errors },
    }),
    async (c) => {
      const { name, shared } = c.req.valid('json');
      return c.json(await createShelf(ctxOf(c), name, shared), 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'patch',
      path: '/shelves/{id}',
      operationId: 'renameShelf',
      summary: 'Rename a shelf',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['shelves'],
      description:
        'Rename a shelf: one’s own, or a shared one that this person made. Whoever runs the server can rename every ' +
        'shared shelf. For others it’s a 403, and for a shared shelf also from an app below level 12.',
      request: { params: IdParam, ...bodyOf(PatchShelfRequest) },
      responses: { 200: json(Shelf), 403: cannotChangeShelf, ...errors },
    }),
    async (c) =>
      c.json(
        await renameShelf(
          ctxOf(c),
          c.req.valid('param').id,
          c.req.valid('json').name,
          shelvesOfApp(c),
        ),
        200,
      ),
  );
  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/shelves/{id}',
      operationId: 'deleteShelf',
      summary: 'Delete a shelf and leave its books in the library',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['shelves'],
      description:
        'Delete a shelf. Its books stay. Who may is as for renaming; a shared one is gone for everyone.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), 403: cannotChangeShelf, ...errors },
    }),
    async (c) => {
      await deleteShelf(ctxOf(c), c.req.valid('param').id, undefined, shelvesOfApp(c));
      return c.json(ok, 200);
    },
  );
  r.openapi(
    route(WRITE, {
      method: 'post',
      path: '/shelves/{id}/books',
      operationId: 'addBookToShelf',
      summary: 'Put books on a shelf',
      'x-carrel': { effect: 'add', idempotent: true },
      tags: ['shelves'],
      description:
        'Put a book (`bookId`), or several at once (`bookIds`), on a shelf. Several go on together or not at all. ' +
        'One that is on it already stays. On a shared shelf anyone can, but only shared books: otherwise it’s a 409, `not_shared`.',
      request: { params: IdParam, ...bodyOf(AddToShelfRequest) },
      responses: {
        200: json(OkResponse),
        409: json(
          ApiErrorBody,
          'Share the book before putting it on a shared shelf (`not_shared`).',
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { bookId, bookIds } = c.req.valid('json');
      await addToShelf(ctxOf(c), c.req.valid('param').id, ...(bookIds ?? [bookId!]));
      return c.json(ok, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/shelves/{id}/books',
      operationId: 'removeBookFromShelfWithBody',
      summary: 'Take the book named in the request body off a shelf',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['shelves'],
      request: { params: IdParam, ...bodyOf(ShelfBookRequest) },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await removeFromShelf(ctxOf(c), c.req.valid('param').id, c.req.valid('json').bookId);
      return c.json(ok, 200);
    },
  );
  r.openapi(
    route(WRITE, {
      method: 'delete',
      path: '/shelves/{id}/books/{bookId}',
      operationId: 'removeBookFromShelf',
      summary: 'Take a book off a shelf',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['shelves'],
      request: { params: ShelfBookParam },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      const p = c.req.valid('param');
      await removeFromShelf(ctxOf(c), p.id, p.bookId);
      return c.json(ok, 200);
    },
  );

  // ---------------------------------------------------------------- Editions
  r.openapi(
    route(READ_MEDIA, {
      method: 'get',
      path: '/editions/{id}',
      operationId: 'getEdition',
      summary: 'Get an edition and its files',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['editions'],
      request: { params: IdParam },
      responses: { 200: json(Edition), ...errors },
    }),
    async (c) => c.json(await getEdition(ctxOf(c), c.req.valid('param').id), 200),
  );

  r.openapi(
    route(READ_MEDIA, {
      method: 'get',
      path: '/editions/{id}/toc',
      operationId: 'getEditionContents',
      summary: 'Get an edition’s table of contents',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['editions'],
      request: { params: IdParam },
      responses: { 200: json(TocResponse), ...errors },
    }),
    async (c) => c.json({ items: await editionToc(ctxOf(c), c.req.valid('param').id) }, 200),
  );

  r.openapi(
    route(
      { ...READ_MEDIA, link: 'work' },
      {
        method: 'get',
        path: '/editions/{id}/work-file',
        operationId: 'getEditionWorkFile',
        summary: 'Get the text or audio timing data for an edition',
        'x-carrel': { effect: 'read', idempotent: true },
        tags: ['editions'],
        description:
          'What a script needs to work on an edition: an ebook’s paragraphs, or an audiobook’s tracks, chapters and ' +
          'transcript with word times. get_download_links (MCP) gives a link to it that needs no token.',
        request: { params: IdParam },
        responses: { 200: json(EditionWorkFile), ...errors },
      },
    ),
    async (c) => {
      const viaLink = c.req.query('k') ? c.get('accessToken')?.tokenId : undefined;
      return c.json(await workFile(ctxOf(c), c.req.valid('param').id, viaLink), 200);
    },
  );

  r.openapi(
    route(READ_MEDIA, {
      method: 'get',
      path: '/editions/{id}/audio',
      operationId: 'getEditionAudio',
      summary: 'Get the tracks and chapters of an audiobook',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['editions'],
      request: { params: IdParam },
      responses: { 200: json(AudioResponse), ...errors },
    }),
    async (c) => c.json(await audioManifest(ctxOf(c), c.req.valid('param').id), 200),
  );

  // ---------------------------------------------------------------- Progress
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/progress/{editionId}',
      operationId: 'getReadingProgress',
      summary: 'Get the saved place in an edition',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['progress'],
      request: { params: EditionParam },
      responses: { 200: json(Progress.nullable()), ...errors },
    }),
    async (c) => c.json(await getProgress(ctxOf(c), c.req.valid('param').editionId), 200),
  );
  r.openapi(
    route(IN_APP, {
      method: 'put',
      path: '/progress/{editionId}',
      operationId: 'saveReadingProgress',
      summary: 'Save the reading or listening place in an edition',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['progress'],
      request: { params: EditionParam, ...bodyOf(PutProgressRequest) },
      responses: {
        200: json(Progress),
        409: json(ApiErrorBody, 'The place is someone else’s (`other_person`)'),
        ...errors,
      },
    }),
    async (c) => {
      const p = await putProgress(ctxOf(c), c.req.valid('param').editionId, c.req.valid('json'));
      return c.json(p, 200);
    },
  );

  // ---------------------------------------------------------------- Search
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/search',
      operationId: 'searchLibrary',
      summary: 'Search book details and passages',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      request: { query: SearchQuery },
      responses: { 200: json(SearchResult), ...errors },
    }),
    async (c) => {
      const q = c.req.valid('query');
      return c.json(
        await search(ctxOf(c), q.q, {
          bookId: q.bookId,
          limit: q.limit,
          offset: q.offset,
          passageBooksOffset: q.passageBooksOffset,
          transcripts: q.transcripts === 'true',
          shelf: q.shelf,
          whose: q.whose,
          sharedBy: q.sharedBy,
          has: q.has,
          lacks: q.lacks,
          audience: q.audience,
        }),
        200,
      );
    },
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/library/search-books',
      operationId: 'searchBooks',
      summary: 'List books matching a library search',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      request: { query: SearchBooksQuery },
      responses: { 200: json(BooksResponse), ...errors },
    }),
    async (c) => c.json(await searchBooks(ctxOf(c), c.req.valid('query')), 200),
  );

  // ---------------------------------------------------------------- Saved views
  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/views',
      operationId: 'listViews',
      summary: 'List one’s saved views',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['library'],
      responses: { 200: json(ViewsResponse), ...errors },
    }),
    async (c) => c.json(await listViews(ctxOf(c)), 200),
  );
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/views',
      operationId: 'saveView',
      summary: 'Save a view of the library under a name',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['library'],
      description:
        'A person’s own, up to 50. A name they have used already is a 409, `name_taken`, unless `replace` is sent, ' +
        'and one more than 50 is a 409, `too_many_views`.',
      request: bodyOf(SaveViewRequest),
      responses: {
        200: json(SavedView),
        409: json(ApiErrorBody, '`name_taken` or `too_many_views`.'),
        ...errors,
      },
    }),
    async (c) => c.json(await saveView(ctxOf(c), c.req.valid('json')), 200),
  );
  r.openapi(
    route(IN_APP, {
      method: 'patch',
      path: '/views/{id}',
      operationId: 'renameView',
      summary: 'Rename a saved view',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['library'],
      request: { params: IdParam, ...bodyOf(RenameViewRequest) },
      responses: {
        200: json(SavedView),
        409: json(ApiErrorBody, 'Another view has the name (`name_taken`).'),
        ...errors,
      },
    }),
    async (c) =>
      c.json(await renameView(ctxOf(c), c.req.valid('param').id, c.req.valid('json').name), 200),
  );
  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/views/{id}',
      operationId: 'deleteView',
      summary: 'Delete a saved view',
      'x-carrel': { effect: 'delete', idempotent: false },
      tags: ['library'],
      request: { params: IdParam },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await deleteView(ctxOf(c), c.req.valid('param').id);
      return c.json(ok, 200);
    },
  );

  // ---------------------------------------------------------------- Sources
  r.openapi(
    route(OWNER, {
      method: 'get',
      path: '/sources',
      operationId: 'listSourceFolders',
      summary: 'List the server’s watched folders',
      'x-carrel': {
        effect: 'read',
        idempotent: true,
        peopleOnly: 'Lists folders watched by the server.',
      },
      tags: ['sources'],
      responses: { 200: json(SourcesResponse), ...errors },
    }),
    async (c) => c.json(await listSources(ctxOf(c)), 200),
  );
  r.openapi(
    route(OWNER, {
      method: 'post',
      path: '/sources',
      operationId: 'addSourceFolder',
      summary: 'Add a folder and queue a scan',
      'x-carrel': {
        effect: 'add',
        idempotent: true,
        peopleOnly: 'Changes which folders the server watches.',
      },
      tags: ['sources'],
      request: bodyOf(CreateSourceRequest),
      responses: { 200: json(Source), 409: errors[400], ...errors },
    }),
    async (c) => {
      const src = await addSource(ctxOf(c), c.req.valid('json'));
      await requestScan(ctxOf(c), src.id).catch(() => undefined);
      return c.json(src, 200);
    },
  );
  r.openapi(
    route(OWNER, {
      method: 'get',
      path: '/sources/browse',
      operationId: 'browseSourceFolders',
      summary: 'Browse folders on the server',
      'x-carrel': {
        effect: 'read',
        idempotent: true,
        peopleOnly: 'Lets the person who runs the server browse its folders.',
      },
      tags: ['sources'],
      request: { query: BrowseQuery },
      responses: { 200: json(BrowseResponse), ...errors },
    }),
    async (c) => c.json(await browse(ctxOf(c), c.req.valid('query').path), 200),
  );
  r.openapi(
    route(OWNER_WRITE, {
      method: 'post',
      path: '/sources/scan',
      operationId: 'scanLibrary',
      summary: 'Queue a scan of one source folder or all of them',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['sources'],
      request: optionalBodyOf(ScanRequest),
      responses: {
        200: json(ScanResponse),
        409: json(
          ApiErrorBody,
          'The person whose folder this is has been removed (`person_removed`).',
        ),
        ...errors,
      },
    }),
    async (c) =>
      c.json({ job: await requestScan(ctxOf(c), (c.req.valid('json') ?? {}).sourceId) }, 200),
  );
  r.openapi(
    route(OWNER, {
      method: 'delete',
      path: '/sources/{id}',
      operationId: 'deleteSourceFolder',
      summary: 'Stop watching a source folder',
      'x-carrel': {
        effect: 'delete',
        idempotent: true,
        peopleOnly: 'Changes which folders the server watches.',
      },
      tags: ['sources'],
      request: { params: IdParam },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await deleteSource(ctxOf(c), c.req.valid('param').id);
      return c.json(ok, 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/needs-a-look',
      operationId: 'listImportIssues',
      summary: 'List imports that need a look',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['sources'],
      responses: { 200: json(NeedsLookResponse), ...errors },
    }),
    async (c) => {
      const ctx = ctxOf(c);
      const items = await listNeedsLook(ctx);
      return c.json({ items }, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/needs-a-look/{id}',
      operationId: 'resolveImportIssue',
      summary: 'Settle an import issue, with the option to merge books or remove a duplicate',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['sources'],
      request: { params: IdParam, ...bodyOf(NeedsLookActionRequest) },
      responses: {
        200: json(OkResponse),
        409: json(
          ApiErrorBody,
          'It was settled in another way meanwhile (`settled`), or can’t be done now: `last_edition`, `job_in_progress`',
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { action, share } = c.req.valid('json');
      await resolveNeedsLook(ctxOf(c), c.req.valid('param').id, action, { share });
      return c.json(ok, 200);
    },
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/jobs',
      operationId: 'listJobs',
      summary: 'List recent or active library jobs',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['sources'],
      request: { query: JobsQuery },
      responses: { 200: json(JobsResponse), ...errors },
    }),
    async (c) => {
      const a = c.req.valid('query').active;
      return c.json({ items: await listJobs(ctxOf(c), a === '1' || a === 'true') }, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/jobs/{id}/cancel',
      operationId: 'cancelJob',
      summary: 'Cancel an import job before it starts',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['sources'],
      description: 'Stop a job that is adding files, before it starts.',
      request: { params: IdParam, ...optionalBodyOf(z.object({})) },
      responses: {
        200: json(Job),
        409: json(ApiErrorBody, 'The import has already started (`too_late`).'),
        ...errors,
      },
    }),
    async (c) => c.json(await cancelLibraryJob(ctxOf(c), c.req.valid('param').id), 200),
  );

  // ---------------------------------------------------------------- Settings
  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/settings',
      operationId: 'getPreferences',
      summary: 'Get personal study and appearance settings',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['settings'],
      responses: { 200: json(Settings), ...errors },
    }),
    async (c) => c.json(await getSettings(ctxOf(c)), 200),
  );
  r.openapi(
    route(IN_APP, {
      method: 'patch',
      path: '/settings',
      operationId: 'updatePreferences',
      summary: 'Change personal study and appearance settings',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['settings'],
      request: bodyOf(PatchSettingsRequest),
      responses: { 200: json(Settings), ...errors },
    }),
    async (c) => c.json(await patchSettings(ctxOf(c), c.req.valid('json')), 200),
  );

  // ---------------------------------------------------------------- Study
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/study/summary',
      operationId: 'getStudySummary',
      summary: 'Get the books with cards due and time to study them',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['study'],
      responses: { 200: json(StudySummary), ...errors },
    }),
    async (c) => c.json(await studySummary(ctxOf(c)), 200),
  );
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/study/stats',
      operationId: 'getStudyStats',
      summary: 'Get flashcard review statistics',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['study'],
      responses: { 200: json(StudyStats), ...errors },
    }),
    async (c) => c.json(await studyStats(ctxOf(c)), 200),
  );
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/decks',
      operationId: 'listDecks',
      summary: 'List flashcard decks',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['study'],
      responses: { 200: json(DecksResponse), ...errors },
    }),
    async (c) => c.json({ items: await listDecks(ctxOf(c)) }, 200),
  );
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/decks/{id}',
      operationId: 'getDeck',
      summary: 'Get a deck and its flashcards',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['study'],
      request: { params: IdParam },
      responses: { 200: json(DeckResponse), ...errors },
    }),
    async (c) => c.json(await getDeck(ctxOf(c), c.req.valid('param').id), 200),
  );
  r.openapi(
    route(WRITE, {
      method: 'post',
      path: '/cards',
      operationId: 'createCard',
      summary: 'Add a flashcard to a deck',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['study'],
      request: bodyOf(CreateCardRequest),
      responses: { 200: json(Card), ...errors },
    }),
    async (c) => c.json(await createCard(ctxOf(c), c.req.valid('json')), 200),
  );
  r.openapi(
    route(WRITE, {
      method: 'patch',
      path: '/cards/{id}',
      operationId: 'updateCard',
      summary: 'Edit, suspend or resume a flashcard',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['study'],
      request: { params: IdParam, ...bodyOf(PatchCardRequest) },
      responses: { 200: json(Card), ...errors },
    }),
    async (c) =>
      c.json(await patchCard(ctxOf(c), c.req.valid('param').id, c.req.valid('json')), 200),
  );
  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/cards/{id}',
      operationId: 'deleteCard',
      summary: 'Delete a flashcard for good',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['study'],
      request: { params: IdParam },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await deleteCard(ctxOf(c), c.req.valid('param').id);
      return c.json(ok, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/review/next',
      operationId: 'getNextReviewCard',
      summary: 'Get the next flashcard to review',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['study'],
      request: { query: ReviewNextQuery },
      responses: { 200: json(ReviewNextResponse), ...errors },
    }),
    async (c) => c.json(await reviewNext(ctxOf(c), c.req.valid('query').deckId || undefined), 200),
  );
  // Registered before /review/{cardId} so "undo" isn't parsed as a card id.
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/review/undo',
      operationId: 'undoReview',
      summary: 'Undo a flashcard review',
      description:
        'With `reviewId` and `cardId`: that answer doesn’t count any more, also if it only arrives later, and the ' +
        'card’s schedule is worked out again from the others. Doing it again changes nothing. Without a body: the ' +
        'last answer that was sent without an id.',
      'x-carrel': { effect: 'change', idempotent: false },
      tags: ['study'],
      request: optionalBodyOf(z.union([UndoRequest, z.object({}).strict()])),
      responses: { 200: json(UndoResponse), 409: json(ApiErrorBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      const which = c.req.valid('json') as UndoRequest | undefined;
      const card = which?.reviewId
        ? await undoReview(ctxOf(c), which)
        : await undoLastReview(ctxOf(c));
      return c.json({ card }, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/review/{cardId}',
      operationId: 'reviewCard',
      summary: 'Record a flashcard review and set its next due date',
      description:
        'With an `id` it can be sent again: it counts once. Answers from several devices all count, in the order ' +
        'they were given. 409 `other_answer` when the id was used for another card or rating.',
      'x-carrel': { effect: 'change', idempotent: false },
      tags: ['study'],
      request: { params: CardParam, ...bodyOf(ReviewRequest) },
      responses: { 200: json(ReviewResponse), 409: json(ApiErrorBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      const { rating, durationMs, deckId, id, answeredAt } = c.req.valid('json');
      return c.json(
        await reviewCard(
          ctxOf(c),
          c.req.valid('param').cardId,
          rating,
          durationMs,
          deckId,
          new Date(),
          { id, at: answeredAt === undefined ? undefined : new Date(answeredAt) },
        ),
        200,
      );
    },
  );

  return r;
}
