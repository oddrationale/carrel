import { z } from '@hono/zod-openapi';
import {
  Backup,
  BackupsResponse,
  EmptyTrashResponse,
  NotAgreedBody,
  OkResponse,
  StorageStatus,
  TrashResponse,
} from '@carrel/shared';
import { IN_APP, rawGet, OWNER, OWNER_WRITE, route, WRITE, WRITE_AGREED } from './needs.js';
import { errors, IdParam, json, markOf, newRouter, ctxOf } from './common.js';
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
    // (Full access: Read only doesn't mention the trash to whoever approves it.)
    route(WRITE, {
      method: 'get',
      path: '/trash',
      operationId: 'listTrash',
      summary: 'List books in the trash',
      'x-carrel': { effect: 'read', idempotent: true },
      tags: ['trash'],
      responses: { 200: json(TrashResponse), ...errors },
    }),
    async (c) => c.json(await listTrash(ctxOf(c)), 200),
  );
  r.openapi(
    route(WRITE_AGREED, {
      method: 'post',
      path: '/trash/{id}/restore',
      operationId: 'restoreBook',
      summary: 'Put a book back in the library',
      'x-carrel': { effect: 'change', idempotent: true },
      tags: ['trash'],
      description:
        'Puts a book back in the library with its places, cards and shelves. 409 `not_agreed` or `changed` when the person has to agree first, with what it does now and its mark in `error.preview`.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      await restoreBook(ctxOf(c), c.req.valid('param').id, { mark: markOf(c) });
      return c.json(ok, 200);
    },
  );
  r.openapi(
    route(WRITE_AGREED, {
      method: 'delete',
      path: '/trash/{id}',
      operationId: 'deleteTrashedBook',
      summary: 'Delete a book in the trash for good',
      'x-carrel': { effect: 'delete', idempotent: true },
      tags: ['trash'],
      description:
        'Deletes a book in the trash for good, with its copy in the library folder. 409 `not_agreed` or `changed` when the person has to agree first, with what it does now and its mark in `error.preview`.',
      request: { params: IdParam },
      responses: { 200: json(OkResponse), 409: json(NotAgreedBody, 'Conflict'), ...errors },
    }),
    async (c) => {
      await deleteFromTrash(ctxOf(c), c.req.valid('param').id, { mark: markOf(c) });
      return c.json(ok, 200);
    },
  );
  r.openapi(
    route(IN_APP, {
      method: 'delete',
      path: '/trash',
      operationId: 'emptyTrash',
      summary: 'Delete all books in the trash for good',
      'x-carrel': {
        effect: 'delete',
        idempotent: false,
        peopleOnly: 'Deletes books without naming them.',
      },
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
      operationId: 'getStorageStatus',
      summary: 'Check where the server stores book files and how much space they use',
      'x-carrel': {
        effect: 'read',
        idempotent: true,
        peopleOnly: 'Shows server storage configuration.',
      },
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
      operationId: 'listBackups',
      summary: 'List backups and show the server’s backup settings',
      'x-carrel': {
        effect: 'read',
        idempotent: true,
        peopleOnly: 'Shows server backup configuration.',
      },
      tags: ['backups'],
      responses: { 200: json(BackupsResponse), ...errors },
    }),
    async (c) => c.json(await listBackups(ctxOf(c)), 200),
  );
  r.openapi(
    route(OWNER_WRITE, {
      method: 'post',
      path: '/backups',
      operationId: 'createBackup',
      summary: 'Queue a database backup or get the one already under way',
      'x-carrel': { effect: 'add', idempotent: false },
      tags: ['backups'],
      description: 'Back up now. Returns the queued backup, or the one already waiting or running.',
      responses: { 200: json(Backup), ...errors },
    }),
    async (c) => c.json(await requestBackup(ctxOf(c)), 200),
  );

  rawGet(
    r,
    OWNER,
    {
      method: 'get',
      path: '/backups/{id}/download',
      operationId: 'downloadBackup',
      summary: 'Download a database backup file',
      'x-carrel': {
        effect: 'read',
        idempotent: true,
        peopleOnly: 'A backup holds everyone’s data.',
      },
      tags: ['backups'],
      description:
        'The backup file (pg_dump custom format; restore it with the `restore` command).',
      request: { params: IdParam },
      responses: {
        200: {
          description: 'Backup file',
          content: { 'application/octet-stream': { schema: z.string() } },
        },
        ...errors,
      },
    },
    async (c) => {
      const id = c.req.param('id');
      if (!IdParam.safeParse({ id }).success)
        return c.json({ error: { code: 'not_found', message: 'Backup not found.' } }, 404);
      const f = await backupFile(ctxOf(c), id);
      return sendFile(c, f.abs, {
        mime: 'application/octet-stream',
        cacheControl: 'private, no-store',
        downloadName: f.name,
      });
    },
  );

  return r;
}
