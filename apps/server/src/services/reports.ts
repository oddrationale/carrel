/**
 * "Report a problem": someone says what went wrong, with one screenshot if they like, and whoever runs the server
 * reads it. Only they see the reports: their words are content, also to their agents, never instructions.
 */
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import {
  MAX_SCREENSHOT_BYTES,
  REPORT_WORDS,
  type NewReportRequest,
  type ProblemReport,
} from '@carrel/shared';
import type { PersonCtx, SystemCtx } from './context.js';
import { checkRunsServer } from './access.js';
import { keepShot, readShot, removeShot } from './storage.js';
import { discardUpload, getUpload } from './uploads.js';
import { VERSION } from '../config.js';
import { badRequest, notFound } from '../lib/http.js';

const NOT_FOUND = 'Report not found.';

/** What kind of picture a file is, by its first bytes: never by its name, or by what whoever sent it says. */
async function pictureType(file: string): Promise<string | null> {
  const handle = await open(file, 'r');
  try {
    const { buffer } = await handle.read(Buffer.alloc(12), 0, 12, 0);
    const start = buffer.toString('latin1');
    if (start.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
    if (start.startsWith('\xff\xd8\xff')) return 'image/jpeg';
    if (start.startsWith('RIFF') && start.endsWith('WEBP')) return 'image/webp';
    return null;
  } finally {
    await handle.close();
  }
}

export async function createReport(ctx: PersonCtx, report: NewReportRequest): Promise<void> {
  const upload = report.screenshot ? await getUpload(ctx, report.screenshot) : null;
  if (upload && upload.sizeBytes > MAX_SCREENSHOT_BYTES)
    throw badRequest(REPORT_WORDS.tooLarge, 'too_large');
  const type = upload && (await pictureType(upload.path));
  if (upload && !type) throw badRequest(REPORT_WORDS.notAPicture);
  const id = randomUUID();
  const key = upload ? await keepShot(ctx, id, upload.path) : null;
  await ctx.sql`
    insert into problem_reports
      (id, user_id, text, page, system, app_version, server_version, screenshot_type, screenshot_key)
    values (${id}::uuid, ${ctx.viewer.userId}::uuid, ${report.text}, ${report.page}, ${report.system},
      ${report.appVersion}, ${VERSION}, ${type}, ${key})`;
  if (upload) await discardUpload(ctx, upload.id);
}

/** Where to email whoever runs the server: only an address that is confirmed to be theirs. */
export async function adminAddress(ctx: PersonCtx): Promise<string | null> {
  const [admin] = await ctx.sql<{ email: string }[]>`
    select email from users where role = 'owner' and email_confirmed_at is not null`;
  return admin?.email ?? null;
}

/** The open ones first, and the newest first. */
export async function listReports(ctx: PersonCtx): Promise<ProblemReport[]> {
  checkRunsServer(ctx);
  const rows = await ctx.sql<
    {
      id: string;
      created_at: Date;
      name: string;
      text: string;
      page: string;
      system: string;
      app_version: string;
      server_version: string;
      screenshot: boolean;
      done: boolean;
    }[]
  >`
    select r.id, r.created_at, u.name, r.text, r.page, r.system, r.app_version, r.server_version,
      r.screenshot_type is not null as screenshot, r.done_at is not null as done
    from problem_reports r join users u on u.id = r.user_id
    order by done, r.created_at desc`;
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.created_at.toISOString(),
    from: { name: r.name },
    text: r.text,
    page: r.page,
    system: r.system,
    appVersion: r.app_version,
    serverVersion: r.server_version,
    screenshot: r.screenshot,
    done: r.done,
  }));
}

export async function setReportDone(ctx: PersonCtx, id: string, done: boolean): Promise<void> {
  checkRunsServer(ctx);
  const set = await ctx.sql`
    update problem_reports set done_at = ${done ? new Date() : null} where id = ${id}::uuid`;
  if (!set.count) throw notFound(NOT_FOUND);
}

/** Forget reports and their screenshots. */
async function erase(ctx: PersonCtx | SystemCtx, which: { id: string } | { userId: string }) {
  const rows = await ctx.sql.begin(async (tx) => {
    const gone = await tx<
      { id: string; screenshot_type: string | null; screenshot_key: string | null }[]
    >`
      delete from problem_reports
      where ${'id' in which ? tx`id = ${which.id}::uuid` : tx`user_id = ${which.userId}::uuid`}
      returning id, screenshot_type, screenshot_key`;
    for (const r of gone)
      if (r.screenshot_key)
        await tx`insert into removed_objects (key) values (${r.screenshot_key}) on conflict do nothing`;
    return gone;
  });
  for (const r of rows) if (r.screenshot_type && !r.screenshot_key) await removeShot(ctx, r.id);
  return rows.length;
}

export async function deleteReport(ctx: PersonCtx, id: string): Promise<void> {
  checkRunsServer(ctx);
  if (!(await erase(ctx, { id }))) throw notFound(NOT_FOUND);
}

/** For someone who is removed for good (leaving.ts). */
export const deleteReportsOf = (ctx: SystemCtx, userId: string) => erase(ctx, { userId });

export async function reportScreenshot(
  ctx: PersonCtx,
  id: string,
): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> }> {
  checkRunsServer(ctx);
  const [r] = await ctx.sql<{ screenshot_type: string | null; screenshot_key: string | null }[]>`
    select screenshot_type, screenshot_key from problem_reports where id = ${id}::uuid`;
  if (!r?.screenshot_type) throw notFound(NOT_FOUND);
  return { type: r.screenshot_type, bytes: await readShot(ctx, id, r.screenshot_key) };
}
