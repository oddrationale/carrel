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
  LibraryHome,
  NeedsLookActionRequest,
  NeedsLookResponse,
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
  Settings,
  Shelf,
  ShelfBookRequest,
  ShelvesResponse,
  Source,
  SourcesResponse,
  StudyStats,
  StudySummary,
  TocResponse,
  UndoResponse,
  parseApiLevel,
} from '@carrel/shared';
import { IN_APP, OWNER, OWNER_WRITE, READ, READ_MEDIA, route, WRITE } from './needs.js';
import {
  bodyOf,
  errors,
  IdParam,
  json,
  newRouter,
  optionalBodyOf,
  ctxOf,
  type AppEnv,
} from './common.js';
import {
  bookDetail,
  bookLetters,
  editionToc,
  getEdition,
  libraryHome,
  listBooks,
} from '../services/books.js';
import {
  addToShelf,
  createShelf,
  deleteShelf,
  renameShelf,
  listAuthors,
  listNeedsLook,
  shelvesForApp,
  patchBook,
  removeFromShelf,
  resolveNeedsLook,
} from '../services/catalog.js';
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
      tags: ['library'],
      responses: { 200: json(LibraryHome), ...errors },
    }),
    async (c) => c.json(await libraryHome(ctxOf(c)), 200),
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/books',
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
      tags: ['library'],
      request: { params: IdParam, ...bodyOf(PatchBookRequest) },
      responses: { 200: json(BookDetail), ...errors },
    }),
    async (c) =>
      c.json(await patchBook(ctxOf(c), c.req.valid('param').id, c.req.valid('json')), 200),
  );

  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/books/{id}',
      tags: ['library'],
      description:
        'Moves the book to the trash (since data safety; it used to delete at once). Restore it with POST /trash/{id}/restore.',
      request: { params: IdParam },
      responses: {
        200: json(OkResponse),
        409: json(ApiErrorBody, 'A job is in progress'),
        ...errors,
      },
    }),
    async (c) => {
      await trashBook(ctxOf(c), c.req.valid('param').id);
      return c.json(ok, 200);
    },
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/authors',
      tags: ['library'],
      responses: { 200: json(AuthorsResponse), ...errors },
    }),
    async (c) => c.json({ items: await listAuthors(ctxOf(c)) }, 200),
  );

  // ---------------------------------------------------------------- Shelves
  // An app from before shared shelves isn't told of any, but opens one from a link (carrel://books?shelf=…). It would
  // say that it's the person's own, so it can't rename or delete it for everyone.
  const shelvesOfApp = (c: Context<AppEnv>) => ({
    onlyOwn: (parseApiLevel(c.req.header(API_LEVEL_HEADER)) ?? 0) < 12,
  });
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/shelves',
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
      tags: ['shelves'],
      description:
        'Rename a shelf: one’s own, or a shared one that this person made. Whoever runs the server can rename every ' +
        'shared shelf. For others it’s a 403, and for a shared shelf also from an app below level 12.',
      request: { params: IdParam, ...bodyOf(PatchShelfRequest) },
      responses: { 200: json(Shelf), ...errors },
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
      tags: ['shelves'],
      description:
        'Delete a shelf. Its books stay. Who may is as for renaming; a shared one is gone for everyone.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), ...errors },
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
      tags: ['shelves'],
      description:
        'Put a book on a shelf. On a shared shelf anyone can, but only a shared book: otherwise it’s a 409, `not_shared`.',
      request: { params: IdParam, ...bodyOf(ShelfBookRequest) },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await addToShelf(ctxOf(c), c.req.valid('param').id, c.req.valid('json').bookId);
      return c.json(ok, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/shelves/{id}/books',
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
        }),
        200,
      );
    },
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/library/search-books',
      tags: ['library'],
      request: { query: SearchBooksQuery },
      responses: { 200: json(BooksResponse), ...errors },
    }),
    async (c) => c.json(await searchBooks(ctxOf(c), c.req.valid('query')), 200),
  );

  // ---------------------------------------------------------------- Sources
  r.openapi(
    route(OWNER, {
      method: 'get',
      path: '/sources',
      tags: ['sources'],
      responses: { 200: json(SourcesResponse), ...errors },
    }),
    async (c) => c.json(await listSources(ctxOf(c)), 200),
  );
  r.openapi(
    route(OWNER, {
      method: 'post',
      path: '/sources',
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
      tags: ['sources'],
      request: optionalBodyOf(ScanRequest),
      responses: { 200: json(ScanResponse), ...errors },
    }),
    async (c) =>
      c.json({ job: await requestScan(ctxOf(c), (c.req.valid('json') ?? {}).sourceId) }, 200),
  );
  r.openapi(
    route(OWNER, {
      method: 'delete',
      path: '/sources/{id}',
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
      tags: ['sources'],
      responses: { 200: json(NeedsLookResponse), ...errors },
    }),
    async (c) => c.json({ items: await listNeedsLook(ctxOf(c)) }, 200),
  );
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/needs-a-look/{id}',
      tags: ['sources'],
      request: { params: IdParam, ...bodyOf(NeedsLookActionRequest) },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await resolveNeedsLook(ctxOf(c), c.req.valid('param').id, c.req.valid('json').action);
      return c.json(ok, 200);
    },
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/jobs',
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
      tags: ['sources'],
      description: 'Stop a job that is adding files, before it starts.',
      request: { params: IdParam, ...optionalBodyOf(z.object({})) },
      responses: { 200: json(Job), 409: json(ApiErrorBody, 'Conflict'), ...errors },
    }),
    async (c) => c.json(await cancelLibraryJob(ctxOf(c), c.req.valid('param').id), 200),
  );

  // ---------------------------------------------------------------- Settings
  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/settings',
      tags: ['settings'],
      responses: { 200: json(Settings), ...errors },
    }),
    async (c) => c.json(await getSettings(ctxOf(c)), 200),
  );
  r.openapi(
    route(IN_APP, {
      method: 'patch',
      path: '/settings',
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
      tags: ['study'],
      responses: { 200: json(StudySummary), ...errors },
    }),
    async (c) => c.json(await studySummary(ctxOf(c)), 200),
  );
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/study/stats',
      tags: ['study'],
      responses: { 200: json(StudyStats), ...errors },
    }),
    async (c) => c.json(await studyStats(ctxOf(c)), 200),
  );
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/decks',
      tags: ['study'],
      responses: { 200: json(DecksResponse), ...errors },
    }),
    async (c) => c.json({ items: await listDecks(ctxOf(c)) }, 200),
  );
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/decks/{id}',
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
      tags: ['study'],
      responses: { 200: json(UndoResponse), ...errors },
    }),
    async (c) => c.json({ card: await undoLastReview(ctxOf(c)) }, 200),
  );
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/review/{cardId}',
      tags: ['study'],
      request: { params: CardParam, ...bodyOf(ReviewRequest) },
      responses: { 200: json(ReviewResponse), ...errors },
    }),
    async (c) => {
      const body = c.req.valid('json');
      return c.json(
        await reviewCard(
          ctxOf(c),
          c.req.valid('param').cardId,
          body.rating,
          body.durationMs,
          body.deckId,
        ),
        200,
      );
    },
  );

  return r;
}
