import { z } from '@hono/zod-openapi';
import {
  Backup,
  BackupsResponse,
  EmptyTrashResponse,
  OkResponse,
  StorageStatus,
  TrashResponse,
} from '@carrel/shared';
import { IN_APP, needs, OWNER, OWNER_WRITE, route } from './needs.js';
import { errors, IdParam, json, newRouter, ctxOf } from './common.js';
import { sendFile } from './send-file.js';
import { deleteFromTrash, emptyTrash, listTrash, restoreBook } from '../services/trash.js';
import { storageStatus } from '../services/storage.js';
import { backupFile, listBackups, requestBackup } from '../services/backups.js';

const ok = { ok: true as const };

/** Data safety: the trash, where book files are stored, and database backups. */
export function dataRoutes() {
  const r = newRouter();

  // ---------------------------------------------------------------- Trash
  r.openapi(
    route(IN_APP, {
      method: 'get',
      path: '/trash',
      tags: ['trash'],
      responses: { 200: json(TrashResponse), ...errors },
    }),
    async (c) => c.json(await listTrash(ctxOf(c)), 200),
  );
  r.openapi(
    route(IN_APP, {
      method: 'post',
      path: '/trash/{id}/restore',
      tags: ['trash'],
      description: 'Puts a book back in the library with its places, cards and shelves.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await restoreBook(ctxOf(c), c.req.valid('param').id);
      return c.json(ok, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/trash/{id}',
      tags: ['trash'],
      description: 'Deletes a book in the trash for good, with its copy in the library folder.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), ...errors },
    }),
    async (c) => {
      await deleteFromTrash(ctxOf(c), c.req.valid('param').id);
      return c.json(ok, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/trash',
      tags: ['trash'],
      description: 'Empties the trash: deletes every book in it for good.',
      responses: { 200: json(EmptyTrashResponse), ...errors },
    }),
    async (c) => c.json({ ok: true as const, deleted: await emptyTrash(ctxOf(c)) }, 200),
  );

  // ---------------------------------------------------------------- Storage
  r.openapi(
    route(OWNER, {
      method: 'get',
      path: '/storage',
      tags: ['storage'],
      description:
        'Where the book files are: on the server’s disk or in a storage bucket, and how much space they take.',
      responses: { 200: json(StorageStatus), ...errors },
    }),
    async (c) => c.json(await storageStatus(ctxOf(c)), 200),
  );

  // ---------------------------------------------------------------- Backups
  r.openapi(
    route(OWNER, {
      method: 'get',
      path: '/backups',
      tags: ['backups'],
      responses: { 200: json(BackupsResponse), ...errors },
    }),
    async (c) => c.json(await listBackups(ctxOf(c)), 200),
  );
  r.openapi(
    route(OWNER_WRITE, {
      method: 'post',
      path: '/backups',
      tags: ['backups'],
      description: 'Back up now. Returns the queued backup, or the one already waiting or running.',
      responses: { 200: json(Backup), ...errors },
    }),
    async (c) => c.json(await requestBackup(ctxOf(c)), 200),
  );

  r.openAPIRegistry.registerPath({
    method: 'get',
    path: '/backups/{id}/download',
    tags: ['backups'],
    description: 'The backup file (pg_dump custom format; restore it with the `restore` command).',
    request: { params: IdParam },
    responses: {
      200: {
        description: 'Backup file',
        content: { 'application/octet-stream': { schema: z.string() } },
      },
      ...errors,
    },
  });
  r.get('/backups/:id/download', needs(OWNER), async (c) => {
    const id = c.req.param('id');
    if (!IdParam.safeParse({ id }).success)
      return c.json({ error: { code: 'not_found', message: 'Backup not found.' } }, 404);
    const f = await backupFile(ctxOf(c), id);
    return sendFile(c, f.abs, {
      mime: 'application/octet-stream',
      cacheControl: 'private, no-store',
      downloadName: f.name,
    });
  });

  return r;
}
