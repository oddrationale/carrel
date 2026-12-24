import { z } from '@hono/zod-openapi';
import {
  AddSegmentsRequest,
  AlignmentQuery,
  AlignmentResponse,
  ApiErrorBody,
  BookDetail,
  CreateDerivedRequest,
  CreateEditionRequest,
  DerivedItem,
  DerivedItemDetail,
  DerivedItemQuery,
  DerivedListQuery,
  DerivedListResponse,
  Edition,
  HideEditionRequest,
  MoveIntoBookRequest,
  NewBookRequest,
  NewBookResponse,
  NewDerivedVersionRequest,
  NotAgreedBody,
  OkResponse,
  PatchDerivedRequest,
  PatchEditionRequest,
  PreviewRequest,
  PreviewResponse,
  PutAlignmentRequest,
  PutTranscriptRequest,
  ShareBooksRequest,
  ShareBooksResponse,
  ShareEditionRequest,
  TranscriptResponse,
  StartUploadRequest,
  Upload,
  UploadPieceQuery,
  UploadProgress,
  UploadQuery,
} from '@carrel/shared';
import { IN_APP, rawGet, READ, READ_MEDIA, route, WRITE, WRITE_AGREED } from './needs.js';
import {
  bodyOf,
  byAgent,
  errors,
  IdParam,
  json,
  markOf,
  newRouter,
  ctxOf,
  withFile,
} from './common.js';
import { sendFile } from './send-file.js';
import {
  finishUpload,
  receivePiece,
  receiveUpload,
  startUpload,
  uploadProgress,
} from '../services/uploads.js';
import {
  addSegments,
  createEdition,
  patchEdition,
  removeEdition,
  removeReplacedAudio,
} from '../services/editions.js';
import { seeBook } from '../services/access.js';
import {
  doLibraryWork,
  isBigWork,
  startLibraryJob,
  type LibraryWork,
} from '../services/library-jobs.js';
import { getEdition } from '../services/books.js';
import { previewChange } from '../services/preview.js';
import { moveIntoBook, separateEdition } from '../services/move-editions.js';
import {
  hideDerived,
  hideEdition,
  shareBooks,
  shareDerived,
  shareEdition,
} from '../services/sharing.js';
import {
  addDerivedVersion,
  createDerived,
  deleteDerived,
  deleteDerivedVersion,
  derivedContent,
  getAlignment,
  getDerived,
  getTranscript,
  listDerived,
  patchDerived,
  putAlignment,
  putTranscript,
} from '../services/derived.js';

const ok = { ok: true as const };
const conflictErr = json(ApiErrorBody, 'Conflict');
/** (Not `id`: an upload link is for any number of files, and `:id` is what a link is for.) */
const UploadParam = z.object({ upload: z.string().toLowerCase() });
const VersionParam = z.object({
  id: z.string().uuid().toLowerCase(),
  version: z.coerce.number().int().min(1),
});

/**
 * The library model: uploads, adding and removing editions, chapter audio, choosing which edition
 * opens, and derived content (summaries, notes, read-along data, transcripts).
 */
export function libraryRoutes() {
  const r = newRouter();

  // ---------------------------------------------------------------- Uploads
  const UPLOADS = { ...WRITE, link: 'upload' } as const;
  const file = {
    content: { 'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) } },
    required: true,
  };
  const noRoom = {
    413: json(ApiErrorBody, 'Too large, or too much waiting to be added'),
    507: json(ApiErrorBody, 'The server’s disk is nearly full'),
  };
  r.openapi(
    route(UPLOADS, {
      method: 'post',
      path: '/uploads',
      operationId: 'uploadFile',
      summary: 'Upload a whole file',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['uploads'],
      description:
        'Upload one file as the raw request body (any content type), named by `?name=`. Returns an id to use ' +
        'within a day in POST /books, POST /books/{id}/editions, POST /editions/{id}/segments or POST /books/{id}/derived.',
      request: { query: UploadQuery, body: file },
      responses: { 201: json(Upload, 'Uploaded'), ...noRoom, ...errors },
    }),
    async (c) => {
      const { name } = c.req.valid('query');
      return c.json(await withFile(c, (body) => receiveUpload(ctxOf(c), name, body)), 201);
    },
  );
  r.openapi(
    route(UPLOADS, {
      method: 'post',
      path: '/uploads/start',
      operationId: 'startUpload',
      summary: 'Start or resume an upload in pieces',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['uploads'],
      description:
        'Start sending a large file in pieces, or go on with one that was cut off (the same `key`, name and size). ' +
        'Without `key`, another request starts a new upload. ' +
        'Then PUT the pieces to /uploads/{upload}, and POST /uploads/{upload}/finish.',
      request: bodyOf(StartUploadRequest),
      responses: { 200: json(UploadProgress), ...noRoom, ...errors },
    }),
    async (c) => c.json(await startUpload(ctxOf(c), c.req.valid('json')), 200),
  );
  r.openapi(
    route(UPLOADS, {
      method: 'get',
      path: '/uploads/{upload}',
      operationId: 'getUploadProgress',
      summary: 'Check how much of an upload has arrived',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['uploads'],
      description: 'How much of a file has arrived.',
      request: { params: UploadParam },
      responses: { 200: json(UploadProgress), ...errors },
    }),
    async (c) => c.json(await uploadProgress(ctxOf(c), c.req.valid('param').upload), 200),
  );
  r.openapi(
    route(UPLOADS, {
      method: 'put',
      path: '/uploads/{upload}',
      operationId: 'uploadFilePiece',
      summary: 'Send the next piece of an upload',
      'x-carrel': { effect: 'add', idempotent: true },
      tags: ['uploads'],
      description:
        'Send the next piece as the raw request body, of any length. `at` is where in the file it starts, which has to be ' +
        '`receivedBytes`. What arrives of a request that is cut off is kept. Check the upload’s progress before resuming. ' +
        'Keep each piece well under a minute.',
      request: { params: UploadParam, query: UploadPieceQuery, body: file },
      responses: {
        200: json(UploadProgress),
        409: json(ApiErrorBody, 'The server is somewhere else in this file (`wrong_offset`)'),
        ...noRoom,
        ...errors,
      },
    }),
    async (c) => {
      const { upload } = c.req.valid('param');
      const { at } = c.req.valid('query');
      return c.json(await withFile(c, (body) => receivePiece(ctxOf(c), upload, at, body)), 200);
    },
  );
  r.openapi(
    route(UPLOADS, {
      method: 'post',
      path: '/uploads/{upload}/finish',
      operationId: 'finishUpload',
      summary: 'Finish an upload after all pieces arrive',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['uploads'],
      description:
        'All pieces are sent. Answers like POST /uploads, and the same again when asked twice.',
      request: { params: UploadParam },
      responses: {
        200: json(Upload),
        409: json(ApiErrorBody, 'Some of it is missing (`not_complete`)'),
        413: noRoom[413],
        ...errors,
      },
    }),
    async (c) => c.json(await finishUpload(ctxOf(c), c.req.valid('param').upload), 200),
  );

  // ---------------------------------------------------------------- Books
  r.openapi(
    route(WRITE, {
      method: 'post',
      path: '/books',
      operationId: 'addBook',
      summary: 'Add a book from uploaded files',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['uploads'],
      description:
        'Add uploaded files to your library as a book: one ebook file, or the audio files of one audiobook in order. ' +
        'One that belongs to a book of yours (same title and author) joins it; in a book you share it’s hidden from others until you show it. Many or large files are added by a ' +
        'job, which the answer has then instead of the book. 409 `duplicate` or `in_trash` when you have it already.',
      request: bodyOf(NewBookRequest),
      responses: {
        201: json(NewBookResponse, 'Added, or being added'),
        409: conflictErr,
        429: json(ApiErrorBody, 'Too much is waiting to be added'),
        ...errors,
      },
    }),
    async (c) => {
      const ctx = ctxOf(c);
      const work: LibraryWork = {
        op: 'add_book',
        req: {
          files: c.req.valid('json').files,
          provenance: { madeBy: 'owner' },
          label: 'files you added',
        },
      };
      if (await isBigWork(ctx, work)) return c.json({ job: await startLibraryJob(ctx, work) }, 201);
      const done = await doLibraryWork(ctx, work);
      const { bookId, newBook } = done.book!;
      const { title } = await seeBook(ctx, bookId);
      const onlyYou = !newBook && !!(await getEdition(ctx, done.editionId)).hidden;
      return c.json(
        { book: { id: bookId, title, joined: !newBook, ...(onlyYou ? { onlyYou } : {}) } },
        201,
      );
    },
  );

  // ---------------------------------------------------------------- Editions
  r.openapi(
    route(WRITE, {
      method: 'post',
      path: '/books/{id}/editions',
      operationId: 'addEdition',
      summary: 'Add an edition to a book from uploaded files',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['editions'],
      description:
        'Add uploaded files to a book as a new edition: one ebook file, or the tracks of an audiobook. ' +
        'With `chapterAudio`, each file is one chapter’s audio and can later be replaced on its own. ' +
        'On a book you share it’s hidden from others, unless `share` is true. With an access token `share` isn’t taken: show it with PUT /editions/{id}/hiding, which asks first.',
      request: { params: IdParam, ...bodyOf(CreateEditionRequest) },
      responses: { 201: json(Edition, 'Added'), 409: conflictErr, ...errors },
    }),
    async (c) => {
      const { share, ...req } = c.req.valid('json');
      return c.json(
        await createEdition(ctxOf(c), c.req.valid('param').id, {
          ...req,
          ...(share && !byAgent(c) ? { share } : {}),
        }),
        201,
      );
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/books/{id}/merge',
      operationId: 'mergeBooks',
      summary: 'Move other books into this book and remove their separate entries',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['editions'],
      description:
        'Move other books into this one, with their files, places, flashcards and notes. By default they go ' +
        'with it, like a workbook, and show under Study (`as`: companion); `as`: full means they are the same ' +
        'book in another format. The moved books stop being books of their own; POST /editions/{id}/separate ' +
        'takes one out again. When this book is shared, what others couldn’t see before stays hidden from them ' +
        'unless `share` is true. 409 `job_in_progress` while a job runs for one of them.',
      request: { params: IdParam, ...bodyOf(MoveIntoBookRequest) },
      responses: { 200: json(BookDetail), 409: conflictErr, ...errors },
    }),
    async (c) => {
      const { bookIds, ...how } = c.req.valid('json');
      return c.json(await moveIntoBook(ctxOf(c), c.req.valid('param').id, bookIds, how), 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/editions/{id}/separate',
      operationId: 'separateEdition',
      summary: 'Move an edition into a private book of its own',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['editions'],
      description:
        'Make an edition a book of its own, with the details it had if it was one before. Answers with that ' +
        'book. 409 `last_edition` for the book’s only edition.',
      request: { params: IdParam },
      responses: { 200: json(BookDetail), 409: conflictErr, ...errors },
    }),
    async (c) => c.json(await separateEdition(ctxOf(c), c.req.valid('param').id), 200),
  );

  r.openapi(
    route(WRITE, {
      method: 'patch',
      path: '/editions/{id}',
      operationId: 'updateEdition',
      summary: 'Edit an edition or make it the default',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['editions'],
      description:
        'Rename an edition, or choose it as the one that opens for its kind (`preferred`).',
      request: { params: IdParam, ...bodyOf(PatchEditionRequest) },
      responses: { 200: json(Edition), ...errors },
    }),
    async (c) =>
      c.json(await patchEdition(ctxOf(c), c.req.valid('param').id, c.req.valid('json')), 200),
  );

  r.openapi(
    route(WRITE, {
      method: 'post',
      path: '/preview',
      operationId: 'previewChange',
      summary: 'Find out what a change would do, without doing it',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['agents'],
      description:
        'Name an operation by its `operationId`, with what it takes in its path and body as `input`. The answer is what ' +
        'it would do now, and a `mark`. Tell the person what it does. When they agree, do it with the mark in ' +
        '`Carrel-Agreed`. It counts for one change, made within half a day. Every operation with ' +
        '`x-carrel.access.mark` is here. The errors are those of the operation, and 409 `busy` when something else is changing it.',
      request: bodyOf(PreviewRequest),
      responses: { 200: json(PreviewResponse), 409: conflictErr, ...errors },
    }),
    async (c) => c.json(await previewChange(ctxOf(c), c.req.valid('json')), 200),
  );

  r.openapi(
    route(WRITE_AGREED, {
      method: 'delete',
      path: '/editions/{id}',
      operationId: 'deleteEdition',
      summary: 'Remove an edition and its files for good',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['editions'],
      description:
        'Remove an edition for good: its files in the library, places, read-along and transcript. ' +
        'Files in the sources stay and aren’t imported again. 409 `last_edition` for the book’s only ' +
        'edition, 409 `job_in_progress` while a job runs for the book. 409 `not_agreed` or `changed` when the ' +
        'person has to agree first, with what it does now and its mark in `error.preview`.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      await removeEdition(ctxOf(c), c.req.valid('param').id, { mark: markOf(c) });
      return c.json(ok, 200);
    },
  );

  r.openapi(
    route(WRITE, {
      method: 'post',
      path: '/editions/{id}/segments',
      operationId: 'addChapterAudio',
      summary: 'Add, insert or replace audiobook tracks',
      'x-carrel': { effect: 'change', idempotent: false },
      tags: ['editions'],
      description:
        'Add chapter audio to an audiobook: append, insert `at` an index, or `replace` the part at an index. ' +
        'Each change is a new version; replaced audio is kept (not played) until DELETE /editions/{id}/replaced. ' +
        'Read-along, the transcript and the listening place move to the new timeline. ' +
        '409 `not_agreed` with an access token when others see the audiobook: add_chapter_audio of the MCP server asks first.',
      request: { params: IdParam, ...bodyOf(AddSegmentsRequest) },
      responses: {
        200: json(Edition),
        409: json(
          ApiErrorBody,
          'Wait for work on this book to finish (`job_in_progress`). For shared audio, use the MCP tool to ask first (`not_agreed`).',
        ),
        ...errors,
      },
    }),
    async (c) =>
      c.json(
        await addSegments(
          ctxOf(c),
          c.req.valid('param').id,
          c.req.valid('json'),
          undefined,
          byAgent(c),
        ),
        200,
      ),
  );

  r.openapi(
    route(WRITE_AGREED, {
      method: 'delete',
      path: '/editions/{id}/replaced',
      operationId: 'deleteReplacedAudio',
      summary: 'Delete replaced audiobook tracks for good',
      'x-carrel': { effect: 'delete', idempotent: false },
      tags: ['editions'],
      description:
        'Delete the audio that newer chapter audio replaced. 409 `not_agreed` or `changed` when the person has to agree first, with what it does now and its mark in `error.preview`.',
      request: { params: IdParam },
      responses: { 200: json(Edition), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      const how = { mark: markOf(c) };
      return c.json(
        (await removeReplacedAudio(ctxOf(c), c.req.valid('param').id, how)).edition,
        200,
      );
    },
  );

  r.openapi(
    route(READ_MEDIA, {
      method: 'get',
      path: '/editions/{id}/alignment',
      operationId: 'getReadAlong',
      summary: 'Get the read-along timing for an edition',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['editions'],
      description:
        'Read-along spans of an audiobook edition against an ebook edition, sorted by time. Accepts ?t=<token>.',
      request: { params: IdParam, query: AlignmentQuery },
      responses: { 200: json(AlignmentResponse), ...errors },
    }),
    async (c) => {
      const ebook = c.req.valid('query').ebook;
      return c.json(await getAlignment(ctxOf(c), c.req.valid('param').id, ebook || undefined), 200);
    },
  );
  r.openapi(
    route(WRITE, {
      method: 'put',
      path: '/editions/{id}/alignment',
      operationId: 'addReadAlongVersion',
      summary: 'Add a new version of an edition’s read-along timing',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['editions'],
      description:
        'Add read-along sync data for this audiobook and an ebook of the same book. A pair that already has ' +
        'it gets a new version. Read it back with GET /editions/{id}/alignment?ebook=.',
      request: { params: IdParam, ...bodyOf(PutAlignmentRequest) },
      responses: { 200: json(DerivedItem), ...errors },
    }),
    async (c) =>
      c.json(await putAlignment(ctxOf(c), c.req.valid('param').id, c.req.valid('json')), 200),
  );

  r.openapi(
    route(WRITE, {
      method: 'put',
      path: '/editions/{id}/transcript',
      operationId: 'addTranscriptVersion',
      summary: 'Add a new version of an audiobook transcript',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['editions'],
      description:
        'Add a transcript (timed lines) for this audiobook; one that exists gets a new version. Its text is ' +
        'searchable (GET /search?transcripts=true).',
      request: { params: IdParam, ...bodyOf(PutTranscriptRequest) },
      responses: { 200: json(DerivedItem), ...errors },
    }),
    async (c) =>
      c.json(await putTranscript(ctxOf(c), c.req.valid('param').id, c.req.valid('json')), 200),
  );

  r.openapi(
    route(READ_MEDIA, {
      method: 'get',
      path: '/editions/{id}/transcript',
      operationId: 'getTranscript',
      summary: 'Get the current transcript for an audiobook',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['editions'],
      request: { params: IdParam },
      responses: { 200: json(TranscriptResponse), ...errors },
    }),
    async (c) => c.json(await getTranscript(ctxOf(c), c.req.valid('param').id), 200),
  );

  // ---------------------------------------------------------------- Sharing
  r.openapi(
    route(WRITE_AGREED, {
      method: 'put',
      path: '/books/sharing',
      operationId: 'setBookSharing',
      summary: 'Share books with everyone on the server or make them private',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['sharing'],
      description:
        'Let everyone on this server see books of yours, or keep them to yourself again. Highlights, ' +
        'flashcards and places are never shared, and summaries and notes only one by one. When you stop, ' +
        'whoever added files, notes or cards to a book ' +
        'goes on with those in a book of their own; sharing it again doesn’t bring them back. 404 or 403 when one ' +
        'of them isn’t yours, and then nothing changes. `failed` has those that couldn’t be changed just now. ' +
        '409 `not_agreed` or `changed` when the person has to agree first, ' +
        'with what it does now and its mark in `error.preview`. One mark is for all of these books.',
      request: bodyOf(ShareBooksRequest),
      responses: { 200: json(ShareBooksResponse), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      const { bookIds, shared } = c.req.valid('json');
      const { failed } = await shareBooks(ctxOf(c), bookIds, shared, { mark: markOf(c) });
      return c.json({ failed }, 200);
    },
  );

  r.openapi(
    route(WRITE_AGREED, {
      method: 'put',
      path: '/editions/{id}/sharing',
      operationId: 'setEditionSharing',
      summary: 'Share a file you added to someone else’s book or make it private',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['sharing'],
      description:
        'Let everyone who sees the book see a file you added to someone else’s book, or keep it to yourself ' +
        'again. 400 for what came with the book, which is shared when the book is. ' +
        '409 `not_agreed` or `changed` when the person has to agree first, ' +
        'with what it does now and its mark in `error.preview`.',
      request: { params: IdParam, ...bodyOf(ShareEditionRequest) },
      responses: { 200: json(Edition), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await shareEdition(ctxOf(c), id, c.req.valid('json').shared, { mark: markOf(c) });
      return c.json(await getEdition(ctxOf(c), id), 200);
    },
  );

  r.openapi(
    route(WRITE_AGREED, {
      method: 'put',
      path: '/editions/{id}/hiding',
      operationId: 'setEditionHidden',
      summary: 'Hide an edition from others or show it again',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['sharing'],
      description:
        'Hide a file that someone else shared on your book, or show it again. Whoever added it keeps it, and ' +
        'sees that it’s hidden from others. ' +
        '409 `not_agreed` or `changed` when the person has to agree first, ' +
        'with what it does now and its mark in `error.preview`.',
      request: { params: IdParam, ...bodyOf(HideEditionRequest) },
      responses: { 200: json(Edition), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await hideEdition(ctxOf(c), id, c.req.valid('json').hidden, { mark: markOf(c) });
      return c.json(await getEdition(ctxOf(c), id), 200);
    },
  );

  r.openapi(
    route(WRITE_AGREED, {
      method: 'put',
      path: '/derived/{id}/sharing',
      operationId: 'setDerivedSharing',
      summary: 'Share a summary or notes of yours or make them private',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['sharing'],
      description:
        'Let everyone who sees the book read a summary, chapter notes or study guide of yours, or keep it to ' +
        'yourself again. Others get the newest version only. 400 for a transcript or read-along, which go with ' +
        'their files, and on a book only you see. ' +
        '409 `not_agreed` or `changed` when the person has to agree first, ' +
        'with what it does now and its mark in `error.preview`.',
      request: { params: IdParam, ...bodyOf(ShareEditionRequest) },
      responses: { 200: json(DerivedItemDetail), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await shareDerived(ctxOf(c), id, c.req.valid('json').shared, { mark: markOf(c) });
      return c.json(await getDerived(ctxOf(c), id), 200);
    },
  );

  r.openapi(
    route(WRITE_AGREED, {
      method: 'put',
      path: '/derived/{id}/hiding',
      operationId: 'setDerivedHidden',
      summary: 'Hide what someone else shared on your book or show it again',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['sharing'],
      description:
        'Hide a summary or notes that someone else shared on your book, or show them again. Whoever made them ' +
        'keeps them, and sees that they’re hidden from others. ' +
        '409 `not_agreed` or `changed` when the person has to agree first, ' +
        'with what it does now and its mark in `error.preview`.',
      request: { params: IdParam, ...bodyOf(HideEditionRequest) },
      responses: { 200: json(DerivedItemDetail), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      await hideDerived(ctxOf(c), id, c.req.valid('json').hidden, { mark: markOf(c) });
      return c.json(await getDerived(ctxOf(c), id), 200);
    },
  );

  // ---------------------------------------------------------------- Derived content
  r.openapi(
    route(READ, {
      method: 'get',
      path: '/books/{id}/derived',
      operationId: 'listDerivedItems',
      summary: 'List the summaries, notes and other material made from a book',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['derived'],
      description:
        'Summaries, notes, transcripts, read-along data and other content made from the book.',
      request: { params: IdParam, query: DerivedListQuery },
      responses: { 200: json(DerivedListResponse), ...errors },
    }),
    async (c) =>
      c.json(
        await listDerived(
          ctxOf(c),
          c.req.valid('param').id,
          c.req.valid('query').kind || undefined,
        ),
        200,
      ),
  );

  r.openapi(
    route(WRITE, {
      method: 'post',
      path: '/books/{id}/derived',
      operationId: 'createDerivedItem',
      summary: 'Add a summary, notes or other material to a book',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['derived'],
      description:
        'Add content made from the book: inline `body` (Markdown, text, up to 2 MB) or an `upload`. ' +
        'Read-along and transcripts have their own endpoints under /editions/{id}.',
      request: { params: IdParam, ...bodyOf(CreateDerivedRequest) },
      responses: { 201: json(DerivedItemDetail, 'Added'), ...errors },
    }),
    async (c) =>
      c.json(await createDerived(ctxOf(c), c.req.valid('param').id, c.req.valid('json')), 201),
  );

  r.openapi(
    route(READ, {
      method: 'get',
      path: '/derived/{id}',
      operationId: 'getDerivedItem',
      summary: 'Get material made from a book and list its versions',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['derived'],
      description:
        'An item with its inline content (the newest version, or `?version=`) and its versions.',
      request: { params: IdParam, query: DerivedItemQuery },
      responses: { 200: json(DerivedItemDetail), ...errors },
    }),
    async (c) =>
      c.json(
        await getDerived(ctxOf(c), c.req.valid('param').id, c.req.valid('query').version),
        200,
      ),
  );

  rawGet(
    r,
    { ...READ, link: 'content' },
    {
      method: 'get',
      path: '/derived/{id}/content',
      operationId: 'downloadDerivedContent',
      summary: 'Get the raw content of material made from a book',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['derived'],
      description: 'The raw content of an item (the newest version, or `?version=`).',
      request: { params: IdParam, query: DerivedItemQuery },
      responses: {
        200: {
          description: 'Content',
          content: { 'application/octet-stream': { schema: z.string() } },
        },
        ...errors,
      },
    },
    async (c) => {
      const id = c.req.param('id');
      const version = DerivedItemQuery.safeParse(c.req.query());
      if (!IdParam.safeParse({ id }).success || !version.success)
        return c.json({ error: { code: 'not_found', message: 'That item wasn’t found.' } }, 404);
      const out = await derivedContent(ctxOf(c), id, version.data.version);
      const disposition = `inline; filename*=UTF-8''${encodeURIComponent(out.name)}`;
      if ('body' in out)
        return c.body(out.body, 200, {
          'Content-Type': out.mime,
          'Content-Disposition': disposition,
          'Cache-Control': 'private, no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
      return sendFile(c, out.file, {
        mime: out.mime,
        cacheControl: 'private, no-cache',
        downloadName: out.name,
      });
    },
  );

  r.openapi(
    route(WRITE_AGREED, {
      method: 'post',
      path: '/derived/{id}/versions',
      operationId: 'addDerivedVersion',
      summary: 'Add a version of material made from a book',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['derived'],
      description:
        'Make the item again: adds a version and keeps the old ones until removed. When others read it, what is ' +
        'saved takes its place for them: 409 `not_agreed` or `changed` when the person has to agree first, ' +
        'with what it does now and its mark in `error.preview`.',
      request: { params: IdParam, ...bodyOf(NewDerivedVersionRequest) },
      responses: { 200: json(DerivedItemDetail), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const mark = markOf(c);
      return c.json(await addDerivedVersion(ctxOf(c), id, c.req.valid('json'), { mark }), 200);
    },
  );

  r.openapi(
    route(WRITE_AGREED, {
      method: 'patch',
      path: '/derived/{id}',
      operationId: 'updateDerivedItem',
      summary: 'Edit the details of material made from a book',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['derived'],
      description:
        'Change the title, or how far into the book it reaches. When others read it: 409 `not_agreed` or ' +
        '`changed` when the person has to agree first, with what it does now and its mark in `error.preview`.',
      request: { params: IdParam, ...bodyOf(PatchDerivedRequest) },
      responses: { 200: json(DerivedItemDetail), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      const mark = markOf(c);
      return c.json(await patchDerived(ctxOf(c), id, c.req.valid('json'), { mark }), 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/derived/{id}',
      operationId: 'deleteDerivedItem',
      summary: 'Delete material made from a book and all its versions',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['derived'],
      description: 'Remove the item and all its versions.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await deleteDerived(ctxOf(c), c.req.valid('param').id);
      return c.json(ok, 200);
    },
  );

  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/derived/{id}/versions/{version}',
      operationId: 'deleteDerivedVersion',
      summary: 'Delete one version of material made from a book',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['derived'],
      description: 'Remove one version. 409 `only_version` when it is the last one.',
      request: { params: VersionParam },
      responses: { 200: json(DerivedItemDetail), 409: conflictErr, ...errors },
    }),
    async (c) => {
      const p = c.req.valid('param');
      return c.json(await deleteDerivedVersion(ctxOf(c), p.id, p.version), 200);
    },
  );

  return r;
}
