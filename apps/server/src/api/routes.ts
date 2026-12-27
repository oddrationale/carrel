import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { z } from '@hono/zod-openapi';
import {
  ApiErrorBody,
  AudioResponse,
  AuthorsResponse,
  BookDetail,
  Bookmark,
  BookmarkList,
  BookmarkPerson,
  PutBookmarkRequest,
  Highlight,
  HighlightList,
  PlaceHighlightRequest,
  PutHighlightRequest,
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
  StudyCards,
  TocResponse,
  UndoRequest,
  UndoResponse,
} from '@carrel/shared';
import { IN_APP, OWNER, OWNER_WRITE, READ, route, WRITE, WRITE_AGREED } from './needs.js';
import { reportRoutes } from './report-routes.js';
import { okAfter, thin } from './thin.js';
import {
  bodyOf,
  errors,
  IdParam,
  json,
  markOf,
  newRouter,
  optionalBodyOf,
  ctxOf,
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
import { libraryCatalog } from '../services/library-catalog.js';
import {
  deleteMark,
  listBookmarks,
  listHighlights,
  putBookmark,
  placeHighlight,
  putHighlight,
} from '../services/marks.js';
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
  restoreCard,
  studyCards,
  getDeck,
  listDecks,
  patchCard,
  reviewCard,
  reviewNext,
  studyStats,
  studySummary,
  undoReview,
} from '../services/study.js';

const EditionParam = z.object({ editionId: z.string().uuid().toLowerCase() });
const CardParam = z.object({ cardId: z.string().uuid().toLowerCase() });
const ShelfBookParam = z.object({
  id: z.string().uuid().toLowerCase(),
  bookId: z.string().uuid().toLowerCase(),
});

/** Tags an answer that apps keep a copy of (one person's) by all that is in it. Returns whether they have this one. */
function hadBefore(c: Context, answer: object): boolean {
  const tag = `W/"${createHash('sha256').update(JSON.stringify(answer)).digest('hex').slice(0, 32)}"`;
  c.header('ETag', tag);
  c.header('Cache-Control', 'private, no-cache');
  return hasTag(c.req.header('if-none-match'), tag);
}

export function apiRoutes() {
  const r = newRouter();

  // ---------------------------------------------------------------- Library
  thin(r, READ, 'get /library/home', {
    operationId: 'getLibraryHome',
    summary: 'Get books in progress, recent books and library totals',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['library'],
    responses: { 200: json(LibraryHome), ...errors },
    run: (ctx) => libraryHome(ctx),
  });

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
      return hadBefore(c, catalog) ? c.body(null, 304) : c.json(catalog, 200);
    },
  );

  thin(r, READ, 'get /library/places', {
    operationId: 'listLibraryPlaces',
    summary: 'Get where this person was last in each book',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['library'],
    description:
      'Their own places, in the books they see now, the last opened first. It goes with the catalog, to fill lists: ' +
      'to open a book, ask for the place in its edition.',
    responses: { 200: json(LibraryPlacesResponse), ...errors },
    run: async (ctx) => ({ items: await libraryPlaces(ctx) }),
  });

  thin(r, READ, 'get /books', {
    operationId: 'listBooks',
    summary: 'List and filter books in the library',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['library'],
    request: { query: BooksQuery },
    responses: { 200: json(BooksResponse), ...errors },
    run: (ctx, { query }) => listBooks(ctx, query),
  });

  thin(r, READ, 'get /library/letters', {
    operationId: 'listLibraryLetters',
    summary: 'Get letter offsets for the book list',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['library'],
    request: { query: BookLettersQuery },
    responses: { 200: json(BookLettersResponse), ...errors },
    run: (ctx, { query }) => bookLetters(ctx, query),
  });

  thin(r, READ, 'get /books/{id}', {
    operationId: 'getBook',
    summary: 'Get a book with its editions, reading places and study material',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['library'],
    request: { params: IdParam },
    responses: { 200: json(BookDetail), ...errors },
    run: (ctx, { param }) => bookDetail(ctx, param.id),
  });

  thin(r, IN_APP, 'patch /books/{id}', {
    operationId: 'updateBook',
    summary: 'Edit a book’s details',
    'x-carrel': { effect: 'change', idempotent: true },
    tags: ['library'],
    request: { params: IdParam, ...bodyOf(PatchBookRequest) },
    responses: { 200: json(BookDetail), ...errors },
    run: (ctx, { param, json }) => patchBook(ctx, param.id, json),
  });

  thin(r, WRITE_AGREED, 'delete /books/{id}', {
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
    run: (ctx, { param }, c) => okAfter(trashBook(ctx, param.id, { mark: markOf(c) })),
  });

  thin(r, READ, 'get /authors', {
    operationId: 'listAuthors',
    summary: 'List authors and their book counts',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['library'],
    responses: { 200: json(AuthorsResponse), ...errors },
    run: async (ctx) => ({ items: await listAuthors(ctx) }),
  });

  thin(r, READ, 'get /series', {
    operationId: 'listSeries',
    summary: 'List series and their book counts',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['library'],
    responses: { 200: json(SeriesResponse), ...errors },
    run: async (ctx) => ({ items: await listSeries(ctx) }),
  });

  // ---------------------------------------------------------------- Shelves
  const cannotChangeShelf = json(
    ApiErrorBody,
    'A shared shelf can be changed by its creator or the person who runs the server (`forbidden`).',
  );
  thin(r, READ, 'get /shelves', {
    operationId: 'listShelves',
    summary: 'List personal and shared shelves',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['shelves'],
    description:
      'The person’s own shelves, which only they see (`items`), and those of the shared library, which ' +
      'everyone on this server sees (`shared`). Only shared books show and count on a shared shelf.',
    responses: { 200: json(ShelvesResponse), ...errors },
    run: (ctx) => shelvesForApp(ctx),
  });
  thin(r, WRITE, 'post /shelves', {
    operationId: 'createShelf',
    summary: 'Create a personal or shared shelf',
    'x-carrel': { effect: 'add', idempotent: false },
    tags: ['shelves'],
    description: 'Make a shelf of one’s own or, with `shared`, one of the shared library.',
    request: bodyOf(CreateShelfRequest),
    responses: { 200: json(Shelf), ...errors },
    run: (ctx, { json }) => createShelf(ctx, json.name, json.shared),
  });
  thin(r, IN_APP, 'patch /shelves/{id}', {
    operationId: 'renameShelf',
    summary: 'Rename a shelf',
    'x-carrel': { effect: 'change', idempotent: true },
    tags: ['shelves'],
    description:
      'Rename a shelf: one’s own, or a shared one that this person made. Whoever runs the server can rename every ' +
      'shared shelf. For others it’s a 403.',
    request: { params: IdParam, ...bodyOf(PatchShelfRequest) },
    responses: { 200: json(Shelf), 403: cannotChangeShelf, ...errors },
    run: (ctx, { param, json }) => renameShelf(ctx, param.id, json.name),
  });
  thin(r, IN_APP, 'delete /shelves/{id}', {
    operationId: 'deleteShelf',
    summary: 'Delete a shelf and leave its books in the library',
    'x-carrel': { effect: 'delete', idempotent: true },
    tags: ['shelves'],
    description:
      'Delete a shelf. Its books stay. Who may is as for renaming; a shared one is gone for everyone.',
    request: { params: IdParam },
    responses: { 200: json(OkResponse), 403: cannotChangeShelf, ...errors },
    run: (ctx, { param }) => okAfter(deleteShelf(ctx, param.id)),
  });
  thin(r, WRITE, 'post /shelves/{id}/books', {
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
      409: json(ApiErrorBody, 'Share the book before putting it on a shared shelf (`not_shared`).'),
      ...errors,
    },
    run: (ctx, { param, json }) =>
      okAfter(addToShelf(ctx, param.id, ...(json.bookIds ?? [json.bookId!]))),
  });
  thin(r, IN_APP, 'delete /shelves/{id}/books', {
    operationId: 'removeBookFromShelfWithBody',
    summary: 'Take the book named in the request body off a shelf',
    'x-carrel': { effect: 'delete', idempotent: true },
    tags: ['shelves'],
    request: { params: IdParam, ...bodyOf(ShelfBookRequest) },
    responses: { 200: json(OkResponse), ...errors },
    run: (ctx, { param, json }) => okAfter(removeFromShelf(ctx, param.id, json.bookId)),
  });
  thin(r, WRITE, 'delete /shelves/{id}/books/{bookId}', {
    operationId: 'removeBookFromShelf',
    summary: 'Take a book off a shelf',
    'x-carrel': { effect: 'delete', idempotent: true },
    tags: ['shelves'],
    request: { params: ShelfBookParam },
    responses: { 200: json(OkResponse), ...errors },
    run: (ctx, { param }) => okAfter(removeFromShelf(ctx, param.id, param.bookId)),
  });

  // ---------------------------------------------------------------- Editions
  thin(r, READ, 'get /editions/{id}', {
    operationId: 'getEdition',
    summary: 'Get an edition and its files',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['editions'],
    request: { params: IdParam },
    responses: { 200: json(Edition), ...errors },
    run: (ctx, { param }) => getEdition(ctx, param.id),
  });

  thin(r, READ, 'get /editions/{id}/toc', {
    operationId: 'getEditionContents',
    summary: 'Get an edition’s table of contents',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['editions'],
    request: { params: IdParam },
    responses: { 200: json(TocResponse), ...errors },
    run: async (ctx, { param }) => ({ items: await editionToc(ctx, param.id) }),
  });

  r.openapi(
    route(
      { ...READ, link: 'work' },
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

  thin(r, READ, 'get /editions/{id}/audio', {
    operationId: 'getEditionAudio',
    summary: 'Get the tracks and chapters of an audiobook',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['editions'],
    request: { params: IdParam },
    responses: { 200: json(AudioResponse), ...errors },
    run: (ctx, { param }) => audioManifest(ctx, param.id),
  });

  // ---------------------------------------------------------------- Progress
  thin(r, READ, 'get /progress/{editionId}', {
    operationId: 'getReadingProgress',
    summary: 'Get the saved place in an edition',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['progress'],
    request: { params: EditionParam },
    responses: { 200: json(Progress.nullable()), ...errors },
    run: (ctx, { param }) => getProgress(ctx, param.editionId),
  });
  thin(r, IN_APP, 'put /progress/{editionId}', {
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
    run: (ctx, { param, json }) => putProgress(ctx, param.editionId, json),
  });

  // ---------------------------------------------------------------- Marks
  for (const [kind, title, item, list, input, read] of [
    ['bookmark', 'Bookmark', Bookmark, BookmarkList, PutBookmarkRequest, listBookmarks],
    ['highlight', 'Highlight', Highlight, HighlightList, PutHighlightRequest, listHighlights],
  ] as const) {
    const path = `/${kind}s` as const;
    r.openapi(
      route(READ, {
        method: 'get',
        path,
        operationId: `list${title}s`,
        summary: `Get your ${kind}s in editions in the library`,
        'x-carrel': { effect: 'read', idempotent: true },
        tags: [`${kind}s`],
        responses: {
          200: json(list),
          304: { description: 'Nothing changed' },
          401: errors[401],
        },
      }),
      async (c) => {
        const answer = await read(ctxOf(c));
        return hadBefore(c, answer) ? c.body(null, 304) : c.json(answer, 200);
      },
    );
    thin(r, IN_APP, `put ${path}/{id}`, {
      operationId: `save${title}`,
      summary: kind === 'bookmark' ? 'Add a bookmark or change its name' : 'Save a highlight',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: [`${kind}s`],
      request: { params: IdParam, ...bodyOf(input) },
      responses: {
        200: json(item),
        ...errors,
        409: json(
          ApiErrorBody,
          kind === 'bookmark'
            ? 'The bookmark is someone else’s (`other_person`)'
            : 'Wrong account (`other_person`) or highlight version (`highlight_version`)',
        ),
        410: json(ApiErrorBody, `${title} deleted (\`deleted\`)`),
      },
      run: (ctx, { param, json }) =>
        'changeId' in json ? putHighlight(ctx, param.id, json) : putBookmark(ctx, param.id, json),
    });
    r.openapi(
      route(IN_APP, {
        method: 'delete',
        path: `${path}/{id}`,
        operationId: `delete${title}`,
        summary: `Delete your ${kind}`,
        'x-carrel': { effect: 'delete', idempotent: true },
        tags: [`${kind}s`],
        request: { params: IdParam, query: BookmarkPerson },
        responses: {
          204: { description: `${title} absent or deleted` },
          400: errors[400],
          401: errors[401],
          409: json(ApiErrorBody, `The ${kind} is someone else’s (\`other_person\`)`),
        },
      }),
      async (c) => {
        await deleteMark(ctxOf(c), kind, c.req.valid('param').id, c.req.valid('query').userId);
        return c.body(null, 204);
      },
    );
  }
  thin(r, IN_APP, 'put /highlights/{id}/place', {
    operationId: 'placeHighlight',
    summary: 'Say where a highlight that moved is in its new ebook',
    'x-carrel': { effect: 'change', idempotent: true },
    tags: ['highlights'],
    description:
      'A highlight whose ebook was deleted moves to another ebook of the book, with `moved`. The app that opens that ' +
      'one looks for the text. Answers with the highlight as it is then: a place that was found before stays.',
    request: { params: IdParam, ...bodyOf(PlaceHighlightRequest) },
    responses: {
      200: json(Highlight),
      ...errors,
      409: json(ApiErrorBody, 'The highlight is someone else’s (`other_person`)'),
      410: json(ApiErrorBody, 'Highlight deleted (`deleted`)'),
    },
    run: (ctx, { param, json }) => placeHighlight(ctx, param.id, json),
  });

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

  thin(r, READ, 'get /library/search-books', {
    operationId: 'searchBooks',
    summary: 'List books matching a library search',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['library'],
    request: { query: SearchBooksQuery },
    responses: { 200: json(BooksResponse), ...errors },
    run: (ctx, { query }) => searchBooks(ctx, query),
  });

  // ---------------------------------------------------------------- Saved views
  thin(r, IN_APP, 'get /views', {
    operationId: 'listViews',
    summary: 'List one’s saved views',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['library'],
    responses: { 200: json(ViewsResponse), ...errors },
    run: (ctx) => listViews(ctx),
  });
  thin(r, IN_APP, 'post /views', {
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
    run: (ctx, { json }) => saveView(ctx, json),
  });
  thin(r, IN_APP, 'patch /views/{id}', {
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
    run: (ctx, { param, json }) => renameView(ctx, param.id, json.name),
  });
  thin(r, IN_APP, 'delete /views/{id}', {
    operationId: 'deleteView',
    summary: 'Delete a saved view',
    'x-carrel': { effect: 'delete', idempotent: false },
    tags: ['library'],
    request: { params: IdParam },
    responses: { 200: json(OkResponse), ...errors },
    run: (ctx, { param }) => okAfter(deleteView(ctx, param.id)),
  });

  // ---------------------------------------------------------------- Sources
  thin(r, OWNER, 'get /sources', {
    operationId: 'listSourceFolders',
    summary: 'List the server’s watched folders',
    'x-carrel': {
      effect: 'read',
      idempotent: true,
      peopleOnly: 'Lists folders watched by the server.',
    },
    tags: ['sources'],
    responses: { 200: json(SourcesResponse), ...errors },
    run: (ctx) => listSources(ctx),
  });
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
  thin(r, OWNER, 'get /sources/browse', {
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
    run: (ctx, { query }) => browse(ctx, query.path),
  });
  thin(r, OWNER_WRITE, 'post /sources/scan', {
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
    run: async (ctx, { json }) => ({ job: await requestScan(ctx, (json ?? {}).sourceId) }),
  });
  thin(r, OWNER, 'delete /sources/{id}', {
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
    run: (ctx, { param }) => okAfter(deleteSource(ctx, param.id)),
  });

  thin(r, IN_APP, 'get /needs-a-look', {
    operationId: 'listImportIssues',
    summary: 'List imports that need a look',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['sources'],
    responses: { 200: json(NeedsLookResponse), ...errors },
    run: async (ctx) => ({ items: await listNeedsLook(ctx) }),
  });
  thin(r, IN_APP, 'post /needs-a-look/{id}', {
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
    run: (ctx, { param, json }) =>
      okAfter(resolveNeedsLook(ctx, param.id, json.action, { share: json.share })),
  });

  thin(r, READ, 'get /jobs', {
    operationId: 'listJobs',
    summary: 'List recent or active library jobs',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['sources'],
    request: { query: JobsQuery },
    responses: { 200: json(JobsResponse), ...errors },
    run: async (ctx, { query }) => ({
      items: await listJobs(ctx, query.active === '1' || query.active === 'true'),
    }),
  });
  thin(r, IN_APP, 'post /jobs/{id}/cancel', {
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
    run: (ctx, { param }) => cancelLibraryJob(ctx, param.id),
  });

  // ---------------------------------------------------------------- Settings
  thin(r, IN_APP, 'get /settings', {
    operationId: 'getPreferences',
    summary: 'Get personal study and appearance settings',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['settings'],
    responses: { 200: json(Settings), ...errors },
    run: (ctx) => getSettings(ctx),
  });
  thin(r, IN_APP, 'patch /settings', {
    operationId: 'updatePreferences',
    summary: 'Change personal study and appearance settings',
    'x-carrel': { effect: 'change', idempotent: true },
    tags: ['settings'],
    request: bodyOf(PatchSettingsRequest),
    responses: { 200: json(Settings), ...errors },
    run: (ctx, { json }) => patchSettings(ctx, json),
  });

  // ---------------------------------------------------------------- Study
  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/study/cards',
      operationId: 'listStudyCards',
      summary: 'Get all your flashcards with their schedules, to keep a copy',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['study'],
      description:
        'Every card in the library, as of one moment, and what else decides which ones come up today. Send the ' +
        '`ETag` of the last answer as `If-None-Match`: when nothing changed, the answer is a 304 without content.',
      responses: {
        200: json(StudyCards),
        304: { description: 'Nothing changed' },
        401: errors[401],
      },
    }),
    async (c) => {
      const cards = await studyCards(ctxOf(c));
      return hadBefore(c, cards) ? c.body(null, 304) : c.json(cards, 200);
    },
  );
  thin(r, READ, 'get /study/summary', {
    operationId: 'getStudySummary',
    summary: 'Get the books with cards due and time to study them',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['study'],
    responses: { 200: json(StudySummary), ...errors },
    run: (ctx) => studySummary(ctx),
  });
  thin(r, READ, 'get /study/stats', {
    operationId: 'getStudyStats',
    summary: 'Get flashcard review statistics',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['study'],
    responses: { 200: json(StudyStats), ...errors },
    run: (ctx) => studyStats(ctx),
  });
  thin(r, READ, 'get /decks', {
    operationId: 'listDecks',
    summary: 'List flashcard decks',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['study'],
    responses: { 200: json(DecksResponse), ...errors },
    run: async (ctx) => ({ items: await listDecks(ctx) }),
  });
  thin(r, READ, 'get /decks/{id}', {
    operationId: 'getDeck',
    summary: 'Get a deck and its flashcards',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['study'],
    request: { params: IdParam },
    responses: { 200: json(DeckResponse), ...errors },
    run: (ctx, { param }) => getDeck(ctx, param.id),
  });
  thin(r, WRITE, 'post /cards', {
    operationId: 'createCard',
    summary: 'Add a flashcard to a deck',
    'x-carrel': { effect: 'add', idempotent: false },
    tags: ['study'],
    request: bodyOf(CreateCardRequest),
    responses: { 200: json(Card), ...errors },
    run: (ctx, { json }) => createCard(ctx, json),
  });
  thin(r, WRITE, 'patch /cards/{id}', {
    operationId: 'updateCard',
    summary: 'Edit, suspend or resume a flashcard',
    'x-carrel': { effect: 'change', idempotent: true },
    tags: ['study'],
    request: { params: IdParam, ...bodyOf(PatchCardRequest) },
    responses: { 200: json(Card), ...errors },
    run: (ctx, { param, json }) => patchCard(ctx, param.id, json),
  });
  thin(r, IN_APP, 'delete /cards/{id}', {
    operationId: 'deleteCard',
    summary: 'Delete a flashcard',
    'x-carrel': { effect: 'delete', idempotent: true },
    tags: ['study'],
    request: { params: IdParam },
    responses: { 200: json(OkResponse), ...errors },
    run: (ctx, { param }) => okAfter(deleteCard(ctx, param.id)),
  });
  thin(r, IN_APP, 'post /cards/{id}/restore', {
    operationId: 'restoreCard',
    summary: 'Undo deleting a flashcard',
    description:
      'Brings back the same card with its schedule and reviews. For an hour after it was deleted, unless the server restarts.',
    'x-carrel': { effect: 'add', idempotent: true },
    tags: ['study'],
    request: { params: IdParam },
    responses: { 200: json(Card), ...errors },
    run: (ctx, { param }) => restoreCard(ctx, param.id),
  });
  thin(r, IN_APP, 'get /review/next', {
    operationId: 'getNextReviewCard',
    summary: 'Get the next flashcard to review',
    'x-carrel': { effect: 'read', idempotent: true },
    tags: ['study'],
    request: { query: ReviewNextQuery },
    responses: { 200: json(ReviewNextResponse), ...errors },
    run: (ctx, { query }) => reviewNext(ctx, query.deckId || undefined),
  });
  // Registered before /review/{cardId} so "undo" isn't parsed as a card id.
  thin(r, IN_APP, 'post /review/undo', {
    operationId: 'undoReview',
    summary: 'Undo a flashcard review',
    description:
      'The answer `reviewId` to the card `cardId` doesn’t count any more, also if it only arrives later, and the ' +
      'card’s schedule is worked out again from the others. Doing it again changes nothing.',
    'x-carrel': { effect: 'change', idempotent: true },
    tags: ['study'],
    request: bodyOf(UndoRequest),
    responses: { 200: json(UndoResponse), 409: json(ApiErrorBody, 'Conflict'), ...errors },
    run: async (ctx, { json }) => ({ card: await undoReview(ctx, json) }),
  });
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

  // (Here, so that agents can run what reads them.)
  r.route('/', reportRoutes());

  return r;
}
