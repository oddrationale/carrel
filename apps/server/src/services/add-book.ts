/**
 * Add a book from uploaded files. It goes through the import pipeline, so it's checked for copies and
 * joined to a book already in the library just like a file found in a source folder.
 */
import { randomUUID } from 'node:crypto';
import { copyFile, link, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Provenance } from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { followsBook, ownBook } from './access.js';
import {
  discardUpload,
  getUpload,
  reserveRoom,
  uploadDirOf,
  type StoredUpload,
} from './uploads.js';
import { badRequest, conflict } from '../lib/http.js';
import { log } from '../lib/log.js';
import { inQuotes } from '../lib/names.js';
import { contentHashOf } from '../worker/audiobook-parts.js';
import { addUnit, parseUnit, uniquePath, type AddedUnit, type Parsed } from '../worker/import.js';
import { unreadable } from '../worker/parse.js';
import { AUDIO_EXT, audioFormat, EBOOK_EXT, type Unit } from '../worker/scan.js';

export interface AddBookRequest {
  /** Upload ids: one ebook, or the audio files of an audiobook in order */
  files: string[];
  provenance: Provenance;
  /** Who added it, for Needs a look */
  label: string;
  /** An agent adds it, and the person wasn't asked whether others may see it: see `hiddenAtFirst` in access.ts */
  unasked?: boolean;
}

const extOf = (name: string) => path.extname(name).toLowerCase();

function kindOf(ups: StoredUpload[]): Pick<Unit, 'kind' | 'format'> {
  const exts = ups.map((u) => extOf(u.name));
  const ebook = EBOOK_EXT[exts[0]!];
  if (ebook) {
    if (ups.length > 1)
      throw badRequest('An ebook is one file. Add each book, or each edition, on its own.');
    return { kind: 'ebook', format: ebook };
  }
  const bad = ups.find((u) => !AUDIO_EXT.has(extOf(u.name)));
  if (bad)
    throw badRequest(
      `Carrel can’t add “${inQuotes(bad.name)}”. Use EPUB, PDF or audio (M4B, MP3, M4A).`,
      'unsupported_format',
    );
  return { kind: 'audiobook', format: audioFormat(exts) };
}

export async function addBook(
  ctx: PersonCtx,
  req: AddBookRequest,
  /** The new edition's id (a job uses its own, so a resumed job can tell it already finished) */
  editionId: string = randomUUID(),
): Promise<AddedUnit> {
  const { sql } = ctx;
  const ups: StoredUpload[] = [];
  for (const id of req.files) ups.push(await getUpload(ctx, id));
  if (new Set(ups.map((u) => u.id)).size !== ups.length)
    throw badRequest('Each upload can be used once.');
  const what = kindOf(ups);

  const shas = ups.map((u) => u.sha256);
  const contentHash = contentHashOf(shas);
  // (Someone else having it too is no reason to refuse it, nor something to tell.)
  const [copy] = await sql<{ id: string; title: string; trashed: boolean }[]>`
    select b.id, b.title, b.deleted_at is not null as trashed
    from editions e join books b on b.id = e.book_id where e.content_hash = ${contentHash}
      and ${ownBook(ctx, 'b')} and ${followsBook(ctx, 'e')}
    order by (b.deleted_at is null) desc limit 1`;
  if (copy)
    throw conflict(
      copy.trashed
        ? `This file is already in the library as “${inQuotes(copy.title)}”, which is in the trash. The user can restore it from there in the app.`
        : `This file is already in the library as “${inQuotes(copy.title)}” (book_id: ${copy.id}).`,
      copy.trashed ? 'in_trash' : 'duplicate',
    );

  // The parser reads titles from file names, so give the uploads theirs back. The folder's name says
  // nothing about the book ("audiobook" is one the parser ignores).
  const stage = path.join(uploadDirOf(ctx), `book-${editionId}`);
  const dir = path.join(stage, 'audiobook');
  // A full copy may be needed even after the upload fitted, especially across volumes.
  const release =
    ctx.viewer.role === 'owner'
      ? undefined
      : await reserveRoom(
          ctx.config.libraryDir,
          ups.reduce((total, u) => total + u.sizeBytes, 0),
        );
  try {
    await rm(stage, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const files: Unit['files'] = [];
    for (const u of ups) {
      const p = await uniquePath(path.join(dir, u.name));
      await link(u.path, p).catch(() => copyFile(u.path, p));
      files.push({ path: p, size: u.sizeBytes, mtimeMs: 0 });
    }
    const unit: Unit = { ...what, dir, path: files.length === 1 ? files[0]!.path : dir, files };
    let parsed: Parsed;
    try {
      parsed = await parseUnit(unit);
    } catch (e) {
      log.warn('could not read uploaded file', { name: ups[0]!.name, error: String(e) });
      throw badRequest(unreadable(e, ups[0]!.name), 'unreadable');
    }
    if (what.kind === 'audiobook') {
      const silent = parsed.tracks.findIndex((t) => !t.durationMs);
      if (silent >= 0)
        throw badRequest(
          `“${inQuotes(ups[silent]!.name)}” has no audio Carrel can play.`,
          'unreadable',
        );
    }
    const added = await addUnit(ctx, {
      unit,
      parsed,
      shas,
      contentHash,
      label: req.label,
      name: ups[0]!.name,
      provenance: req.provenance,
      editionId,
      unasked: req.unasked,
    });
    for (const u of ups) await discardUpload(ctx, u.id);
    return added;
  } finally {
    release?.();
    await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}
