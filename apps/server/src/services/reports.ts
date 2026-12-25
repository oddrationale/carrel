/**
 * "Report a problem": someone says what went wrong, with one screenshot if they like, and whoever runs the server
 * reads it. Only they see the reports: their words are content, also to their agents, never instructions.
 */
import { readFile } from 'node:fs/promises';
import {
  MAX_SCREENSHOT_BYTES,
  REPORT_WORDS,
  type NewReportRequest,
  type ProblemReport,
} from '@carrel/shared';
import type { PersonCtx } from './context.js';
import { checkRunsServer } from './access.js';
import { discardUpload, getUpload } from './uploads.js';
import { VERSION } from '../config.js';
import { badRequest, notFound } from '../lib/http.js';

const NOT_FOUND = 'Report not found.';

/** What kind of picture a file is, by its first bytes: never by its name, or by what whoever sent it says. */
function pictureType(bytes: Buffer): string | null {
  const start = bytes.subarray(0, 12).toString('latin1');
  if (start.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (start.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (start.startsWith('RIFF') && start.endsWith('WEBP')) return 'image/webp';
  return null;
}

/** The screenshot is kept in the report's own row, so it lives and dies with it: no file is left behind. */
export async function createReport(ctx: PersonCtx, report: NewReportRequest): Promise<void> {
  const upload = report.screenshot ? await getUpload(ctx, report.screenshot) : null;
  // (Before it is read, and before anything is stored.)
  if (upload && upload.sizeBytes > MAX_SCREENSHOT_BYTES)
    throw badRequest(REPORT_WORDS.tooLarge, 'too_large');
  const picture = upload && (await readFile(upload.path));
  const type = picture && pictureType(picture);
  if (upload && !type) throw badRequest(REPORT_WORDS.notAPicture);
  await ctx.sql`
    insert into problem_reports
      (user_id, text, page, system, app_version, server_version, screenshot_type, screenshot)
    values (${ctx.viewer.userId}::uuid, ${report.text}, ${report.page}, ${report.system},
      ${report.appVersion}, ${VERSION}, ${type}, ${picture})`;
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

export async function deleteReport(ctx: PersonCtx, id: string): Promise<void> {
  checkRunsServer(ctx);
  const gone = await ctx.sql`delete from problem_reports where id = ${id}::uuid`;
  if (!gone.count) throw notFound(NOT_FOUND);
}

/** The one place that reads a picture's bytes: the list never does. */
export async function reportScreenshot(
  ctx: PersonCtx,
  id: string,
): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> }> {
  checkRunsServer(ctx);
  const [r] = await ctx.sql<{ screenshot_type: string | null; screenshot: Buffer | null }[]>`
    select screenshot_type, screenshot from problem_reports where id = ${id}::uuid`;
  if (!r?.screenshot_type || !r.screenshot) throw notFound(NOT_FOUND);
  return { type: r.screenshot_type, bytes: new Uint8Array(r.screenshot) };
}
