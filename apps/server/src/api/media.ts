import { existsSync } from 'node:fs';
import { z } from '@hono/zod-openapi';
import { streamSSE } from 'hono/streaming';
import { ApiErrorBody, AudioLinks, CoverSize, Job, LibraryEvent, MediaLink } from '@carrel/shared';
import type { AppCtx } from '../services/context.js';
import { IN_APP, rawGet, READ_MEDIA, route } from './needs.js';
import { mayHear } from '../services/access.js';
import { ctxOf, errors, IdParam, json, newRouter, whileSignedIn } from './common.js';
import { sendFile, sendObject } from './send-file.js';
import { coverFile } from '../services/catalog.js';
import { needBucket, storedFile } from '../services/storage.js';
import { signSessionLink } from '../services/tokens.js';
import { audioManifest } from '../services/work-file.js';
import { HttpError, notFound } from '../lib/http.js';
import { mimeFor } from './static.js';
import { log } from '../lib/log.js';

const uuid = z.string().uuid().toLowerCase();
/** The player asks for the next track with the address it got at the start, so that lasts a day's listening. */
const LISTENING_MS = 12 * 3600_000;

export function mediaRoutes(app: AppCtx) {
  const r = newRouter();
  const err = { description: 'Error', content: { 'application/json': { schema: ApiErrorBody } } };

  rawGet(
    r,
    { ...READ_MEDIA, link: 'file' },
    {
      method: 'get',
      path: '/files/{id}',
      operationId: 'downloadFile',
      summary: 'Download all or part of an edition file',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['media'],
      description: 'File bytes. Supports Range (206), ETag/If-None-Match (304) and HEAD.',
      request: {
        params: z.object({ id: uuid }),
        query: z.object({ k: z.string().optional(), t: z.string().optional() }),
      },
      responses: {
        200: {
          description: 'Whole file',
          content: { 'application/octet-stream': { schema: z.string() } },
        },
        206: {
          description: 'Partial content',
          content: { 'application/octet-stream': { schema: z.string() } },
        },
        304: { description: 'Not modified' },
        404: err,
        416: { description: 'Range not satisfiable' },
        502: json(ApiErrorBody, 'The storage bucket did not send the file (`storage_error`).'),
        503: json(
          ApiErrorBody,
          'The file is in a storage bucket that needs to be configured (`storage_unavailable`).',
        ),
      },
    },
    async (c) => {
      const ctx = ctxOf(c);
      const id = c.req.param('id') ?? '';
      if (!uuid.safeParse(id).success)
        return c.json({ error: { code: 'not_found', message: 'File not found.' } }, 404);
      let f = await storedFile(ctx, id);
      // A file can move to the bucket between reading its row and opening it.
      if (f && !f.objectKey && !existsSync(f.abs)) f = await storedFile(ctx, id);
      if (!f) return c.json({ error: { code: 'not_found', message: 'File not found.' } }, 404);
      const opts = {
        mime: f.mime,
        etag: `"${f.sha256.slice(0, 32)}"`,
        cacheControl: 'private, max-age=86400',
        downloadName: f.name,
      };
      if (!f.objectKey) return sendFile(c, f.abs, opts);
      try {
        return await sendObject(c, needBucket(ctx), f.objectKey, { ...opts, size: f.size });
      } catch (e) {
        if (e instanceof HttpError || c.req.raw.signal.aborted) throw e;
        log.warn('the storage bucket did not send a file', { fileId: id, error: String(e) });
        throw new HttpError(
          502,
          'storage_error',
          'Can’t get this file from the storage bucket. Try again.',
        );
      }
    },
  );

  rawGet(
    r,
    { ...READ_MEDIA, link: 'cover' },
    {
      method: 'get',
      path: '/books/{id}/cover',
      operationId: 'getBookCover',
      summary: 'Get a book’s cover image',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['media'],
      description:
        'Cover image: at most 1200 pixels wide, with `size=sm` 320 and with `size=xs` 240 (WebP, made when it is ' +
        'first asked for). 404 means: draw the typographic placeholder.',
      request: {
        params: z.object({ id: uuid }),
        query: z.object({
          size: CoverSize.optional(),
          k: z.string().optional(),
          t: z.string().optional(),
        }),
      },
      responses: {
        200: {
          description: 'Image',
          content: {
            'image/jpeg': { schema: z.string() },
            'image/webp': { schema: z.string() },
          },
        },
        404: err,
      },
    },
    async (c) => {
      const id = c.req.param('id');
      if (!uuid.safeParse(id).success)
        return c.json({ error: { code: 'not_found', message: 'No cover.' } }, 404);
      const size = CoverSize.catch('lg').parse(c.req.query('size'));
      const file = await coverFile(ctxOf(c), id, size);
      if (!file) return c.json({ error: { code: 'not_found', message: 'No cover.' } }, 404);
      return sendFile(c, file, { mime: mimeFor(file), cacheControl: 'private, max-age=86400' });
    },
  );

  // For what the Android app can't send its sign-in with: the reader's web view, the player and the lock screen.
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/files/{id}/link',
      operationId: 'getFileLink',
      summary: 'Get a temporary link to an edition file',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['media'],
      description:
        'An address for this file alone. It works for an hour, or until this device signs out.',
      request: { params: IdParam },
      responses: { 200: json(MediaLink), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      if (!(await storedFile(ctxOf(c), id))) throw notFound('File not found.');
      const { key, expiresAt } = signSessionLink(app, c.get('sessionId'), 'file', id);
      return c.json({ url: `/api/v1/files/${id}?k=${key}`, expiresAt }, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/books/{id}/cover/link',
      operationId: 'getBookCoverLink',
      summary: 'Get a temporary link to a book’s cover',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['media'],
      description: 'The same for a book’s cover.',
      request: { params: IdParam },
      responses: { 200: json(MediaLink), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const { id } = c.req.valid('param');
      if (!(await coverFile(ctxOf(c), id, 'lg'))) throw notFound('No cover.');
      const { key, expiresAt } = signSessionLink(app, c.get('sessionId'), 'cover', id);
      return c.json({ url: `/api/v1/books/${id}/cover?k=${key}`, expiresAt }, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/editions/{id}/audio/link',
      operationId: 'getEditionAudioLinks',
      summary: 'Get the audiobook chapters and temporary links to its tracks',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['media'],
      description:
        'An audiobook’s tracks and chapters (as `GET /editions/{id}/audio`), with an address for each track that works for 12 hours, or until this device signs out.',
      request: { params: IdParam },
      responses: { 200: json(AudioLinks), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const audio = await audioManifest(ctxOf(c), c.req.valid('param').id);
      const now = Date.now();
      const tracks = audio.tracks.map((t) => {
        const { key } = signSessionLink(
          app,
          c.get('sessionId'),
          'file',
          t.fileId,
          now,
          LISTENING_MS,
        );
        return { ...t, url: `${t.url}?k=${key}` };
      });
      const expiresAt = new Date(now + LISTENING_MS).toISOString();
      return c.json({ ...audio, tracks, expiresAt }, 200);
    },
  );

  rawGet(
    r,
    { ...IN_APP, sessionInUrl: true },
    {
      method: 'get',
      path: '/events',
      operationId: 'streamLibraryEvents',
      summary: 'Follow live library and job updates',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['events'],
      description: 'Server-sent events: `job` (Job) and `library` ({ reason, bookId? }) nudges.',
      request: { query: z.object({ t: z.string().optional() }) },
      responses: {
        200: {
          description: 'text/event-stream',
          content: { 'text/event-stream': { schema: z.union([Job, LibraryEvent]) } },
        },
      },
    },
    (c) => {
      const hears = mayHear(ctxOf(c));
      c.header('Cache-Control', 'no-cache, no-transform');
      c.header('X-Accel-Buffering', 'no');
      const res = streamSSE(c, async (stream) => {
        const queue: { event: string; data: string }[] = [];
        let wake: (() => void) | undefined;
        const unsubscribe = app.hub?.subscribe(hears, (msg) => {
          queue.push({ event: msg.type, data: JSON.stringify(msg.data) });
          wake?.();
        });
        let closed = false;
        stream.onAbort(() => {
          closed = true;
          unsubscribe?.();
          wake?.();
        });
        await stream.writeSSE({ event: 'hello', data: JSON.stringify({ ok: true }) });
        while (!closed) {
          while (queue.length) {
            const m = queue.shift()!;
            await stream.writeSSE(m);
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
            setTimeout(resolve, 25_000);
          });
          wake = undefined;
          if (!queue.length && !closed) {
            try {
              await stream.write(': ping\n\n');
            } catch (e) {
              log.debug('sse write failed', { error: String(e) });
              closed = true;
            }
          }
        }
        unsubscribe?.();
      });
      return new Response(whileSignedIn(c, res.body!), res);
    },
  );

  return r;
}
