/**
 * MCP tasks (extension `io.modelcontextprotocol/tasks`) on Carrel's jobs: a task's id is the job's id,
 * so tasks survive restarts and show in the apps. Backups have their own table and work the same way.
 * Clients that don't know tasks poll the same thing with the `job_status` tool.
 */
import {
  ProtocolError,
  ProtocolErrorCode,
  type CallToolResult,
  type ServerContext,
} from '@modelcontextprotocol/server';
import {
  TasksExtension,
  type CreateTaskParams,
  type DetailedTask,
  type Task,
  type TaskAccess,
  type TaskStore,
} from '@modelcontextprotocol/server/ext/tasks';
import type { Job } from '@carrel/shared';
import { forPerson, type AppCtx, type PersonCtx } from '../services/context.js';
import { personById } from '../services/people.js';
import { backupStatus } from '../services/backups.js';
import { stopLibraryJob, type LibraryResult } from '../services/library-jobs.js';
import { seeJobResult } from '../services/sources.js';
import { recordActivity, type TokenIdentity } from '../services/tokens.js';
import { log } from '../lib/log.js';
import type { ScanResult } from '../worker/index.js';
import { addedText, scanText } from './added.js';
import { plain } from './format.js';
import { withShortIds } from './ids.js';

/** jobs.result: of an import, or of a scan (older rows have neither). */
type JobResult = Partial<LibraryResult & ScanResult> | null;

const POLL_MS = 3000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface WorkStatus {
  id: string;
  status: 'working' | 'completed' | 'cancelled';
  message: string;
  progress?: number;
  createdAt: string;
  updatedAt: string;
  /** Set once it's over: what to tell the agent */
  result?: { text: string; isError: boolean };
}

/** The state of a job or backup of the viewer's, or null. */
export async function workStatus(ctx: PersonCtx, id: string): Promise<WorkStatus | null> {
  if (!UUID.test(id)) return null;
  const mine = await seeJobResult(ctx, id);
  if (mine) return fromJob(ctx, mine.job, mine.result as JobResult);
  const b = await backupStatus(ctx, id);
  if (!b) return null;
  const base = { id, createdAt: b.createdAt, updatedAt: b.finishedAt ?? b.createdAt };
  if (b.status === 'done')
    return {
      ...base,
      status: 'completed',
      message: 'Backup finished',
      result: {
        text: `Backup finished${b.sizeBytes ? ` (${Math.ceil(b.sizeBytes / 1024 / 1024)} MB)` : ''}.`,
        isError: false,
      },
    };
  if (b.status === 'failed')
    return {
      ...base,
      status: 'completed',
      message: 'Backup failed',
      result: {
        text: `The backup failed: ${plain(b.error ?? 'unknown reason', 1000)}`,
        isError: true,
      },
    };
  return {
    ...base,
    status: 'working',
    message: b.status === 'queued' ? 'Waiting to start' : 'Backing up',
  };
}

async function fromJob(ctx: PersonCtx, job: Job, result: JobResult): Promise<WorkStatus> {
  const label = plain(job.label, 500);
  const base = {
    id: job.id,
    createdAt: job.createdAt,
    updatedAt: job.finishedAt ?? new Date().toISOString(),
    ...(job.progress !== undefined ? { progress: job.progress } : {}),
  };
  if (job.status === 'done') {
    let text = `${label}: done.`;
    // (the edition may have been removed since)
    if (result?.editionId) text = await addedText(ctx, result as LibraryResult).catch(() => text);
    else if (result?.added) text = await scanText(ctx, result as ScanResult);
    return { ...base, status: 'completed', message: label, result: { text, isError: false } };
  }
  if (job.status === 'failed')
    return {
      ...base,
      status: 'completed',
      message: label,
      result: {
        text: `${label} failed: ${plain(job.error ?? 'unknown reason', 1000)}`,
        isError: true,
      },
    };
  if (job.status === 'cancelled') return { ...base, status: 'cancelled', message: 'Stopped' };
  return {
    ...base,
    status: 'working',
    message: job.status === 'queued' ? `${label} (waiting to start)` : label,
  };
}

/** Whose connection it is, and what it may do. */
export interface TaskCaller {
  who: TokenIdentity;
  agent: string;
}

class JobTaskStore implements TaskStore {
  constructor(
    private app: AppCtx,
    private caller: TaskCaller,
  ) {}

  /** The context of whoever is asking, as they are now. */
  private async asCaller(principal: string | null | undefined): Promise<PersonCtx | null> {
    const person = principal ? await personById(this.app, principal) : null;
    const { who, agent } = this.caller;
    return person && forPerson(this.app, person, { kind: 'token', token: who, client: agent });
  }

  /** The tool has already made the job; a task is a view of it, so it's durable from the start. */
  async create(p: CreateTaskParams): Promise<Task> {
    const id = p.context?.workId;
    const ctx = await this.asCaller(p.principal);
    const w = ctx && typeof id === 'string' ? await workStatus(ctx, id) : null;
    if (!w) throw new Error('A task needs a job that belongs to the caller.');
    return {
      taskId: w.id,
      status: 'working',
      statusMessage: w.message,
      createdAt: w.createdAt,
      lastUpdatedAt: w.updatedAt,
      ttlMs: null,
      pollIntervalMs: POLL_MS,
    };
  }

  async get(taskId: string, access?: TaskAccess): Promise<DetailedTask | undefined> {
    const ctx = await this.asCaller(access?.principal);
    const w = ctx && (await workStatus(ctx, taskId));
    if (!ctx || !w) return undefined;
    const base = {
      taskId: w.id,
      statusMessage: w.message,
      createdAt: w.createdAt,
      lastUpdatedAt: w.updatedAt,
      ttlMs: null,
      pollIntervalMs: POLL_MS,
    };
    if (w.status === 'completed') {
      const result: CallToolResult = {
        content: [{ type: 'text', text: await withShortIds(ctx, w.result!.text) }],
        isError: w.result!.isError,
      };
      return { ...base, status: 'completed', result };
    }
    return { ...base, status: w.status };
  }

  /** Carrel's tasks never ask for input. */
  async update(): Promise<boolean> {
    return false;
  }

  async cancel(taskId: string, access?: TaskAccess): Promise<boolean> {
    const ctx = await this.asCaller(access?.principal);
    const w = ctx && (await workStatus(ctx, taskId));
    if (!ctx || !w) return false;
    const { who, agent } = this.caller;
    if (who.scope !== 'write')
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        'This connection is Read only, so it can’t stop anything.',
      );
    // Only additions that haven't started can be stopped; anything else runs to its end.
    const r = await stopLibraryJob(ctx, taskId).catch(() => undefined);
    if (r?.stopped)
      await recordActivity(ctx, who, {
        tool: 'stop_job',
        summary: `Stopped: ${plain(r.job.label, 480)}`,
        bookId: r.job.bookId,
        client: agent,
      }).catch((e) => log.warn('could not record token activity', { error: String(e) }));
    return true;
  }
}

export const principalOf = (ctx: ServerContext): string | undefined => {
  const id = ctx.http?.authInfo?.extra?.userId;
  return typeof id === 'string' ? id : undefined;
};

/** For one request: what may be done with a task goes by the connection it comes from. */
export const tasksExtension = (app: AppCtx, caller: TaskCaller) =>
  new TasksExtension(new JobTaskStore(app, caller), {
    principal: principalOf,
    defaultTtlMs: null,
    defaultPollIntervalMs: POLL_MS,
  });
