import path from 'node:path';
import { z } from '@hono/zod-openapi';
import { streamSSE } from 'hono/streaming';
import { ApiErrorBody, CoverSize, Job, LibraryEvent } from '@carrel/shared';
import type { Ctx } from '../services/context.js';
import { newRouter } from './common.js';
import { sendFile } from './send-file.js';
import { coverFile } from '../services/catalog.js';
import { absInLibrary } from '../services/library.js';
import { mimeFor } from './static.js';
import { log } from '../lib/log.js';

const uuid = z.string().uuid();

export function mediaRoutes(ctx: Ctx) {
  const r = newRouter();
  const reg = r.openAPIRegistry;
  const err = { description: 'Error', content: { 'application/json': { schema: ApiErrorBody } } };

  reg.registerPath({
    method: 'get',
    path: '/files/{id}',
    tags: ['media'],
    description:
      'File bytes. Supports Range (206), ETag/If-None-Match (304) and HEAD. Accepts cookie, bearer or ?t=<token>.',
    request: { params: z.object({ id: uuid }), query: z.object({ t: z.string().optional() }) },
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
    },
  });
  r.get('/files/:id', async (c) => {
    const id = c.req.param('id') ?? '';
    if (!uuid.safeParse(id).success)
      return c.json({ error: { code: 'not_found', message: 'File not found.' } }, 404);
    const [f] = await ctx.sql<
      {
        rel_path: string;
        mime: string;
        sha256: string;
        size_bytes: number;
        name: string;
        folder: string;
      }[]
    >`
      select f.rel_path, f.mime, f.sha256, f.size_bytes, f.name, b.folder
      from files f join editions e on e.id = f.edition_id join books b on b.id = e.book_id where f.id = ${id}::uuid`;
    if (!f) return c.json({ error: { code: 'not_found', message: 'File not found.' } }, 404);
    const abs = absInLibrary(ctx.config.libraryDir, path.join(f.folder, f.rel_path));
    return sendFile(c, abs, {
      mime: f.mime,
      etag: `"${f.sha256.slice(0, 32)}"`,
      cacheControl: 'private, max-age=86400',
      downloadName: f.name,
    });
  });

  reg.registerPath({
    method: 'get',
    path: '/books/{id}/cover',
    tags: ['media'],
    description: 'Cover image. 404 means: draw the typographic placeholder.',
    request: {
      params: z.object({ id: uuid }),
      query: z.object({ size: CoverSize.optional(), t: z.string().optional() }),
    },
    responses: {
      200: { description: 'Image', content: { 'image/jpeg': { schema: z.string() } } },
      404: err,
    },
  });
  r.get('/books/:id/cover', async (c) => {
    const id = c.req.param('id');
    if (!uuid.safeParse(id).success)
      return c.json({ error: { code: 'not_found', message: 'No cover.' } }, 404);
    const size = c.req.query('size') === 'sm' ? 'sm' : 'lg';
    const file = await coverFile(ctx, id, size);
    if (!file) return c.json({ error: { code: 'not_found', message: 'No cover.' } }, 404);
    return sendFile(c, file, { mime: mimeFor(file), cacheControl: 'private, max-age=86400' });
  });

  reg.registerPath({
    method: 'get',
    path: '/events',
    tags: ['events'],
    description:
      'Server-sent events: `job` (Job) and `library` ({ reason, bookId? }) nudges. Accepts cookie, bearer or ?t=<token>.',
    request: { query: z.object({ t: z.string().optional() }) },
    responses: {
      200: {
        description: 'text/event-stream',
        content: { 'text/event-stream': { schema: z.union([Job, LibraryEvent]) } },
      },
    },
  });
  r.get('/events', (c) => {
    c.header('Cache-Control', 'no-cache, no-transform');
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async (stream) => {
      const queue: { event: string; data: string }[] = [];
      let wake: (() => void) | undefined;
      const unsubscribe = ctx.hub?.subscribe((msg) => {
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
  });

  return r;
}
