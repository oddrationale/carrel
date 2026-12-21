/**
 * MCP tasks (extension `io.modelcontextprotocol/tasks`) on Carrel's jobs: a task's id is the job's id,
 * so tasks survive restarts and show in the apps. Backups have their own table and work the same way.
 * Clients that don't know tasks poll the same thing with the `job_status` tool.
 */
import type { CallToolResult, ServerContext } from '@modelcontextprotocol/server';
import {
  TasksExtension,
  type CreateTaskParams,
  type DetailedTask,
  type Task,
  type TaskAccess,
  type TaskStore,
} from '@modelcontextprotocol/server/ext/tasks';
import type { Job } from '@carrel/shared';
import type { Ctx } from '../services/context.js';
import { backupStatus } from '../services/backups.js';
import { cancelLibraryJob, type LibraryResult } from '../services/library-jobs.js';
import { getJob } from '../services/sources.js';
import type { ScanResult } from '../worker/index.js';
import { addedText, scanText } from './added.js';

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

/** The state of a job or backup this user may see, or null. */
export async function workStatus(ctx: Ctx, id: string, userId: string): Promise<WorkStatus | null> {
  if (!UUID.test(id)) return null;
  const [mine] = await ctx.sql<{ result: JobResult }[]>`
    select result from jobs where id = ${id}::uuid and (user_id = ${userId}::uuid or user_id is null)`;
  if (mine) {
    const job = (await getJob(ctx, id))!;
    return fromJob(ctx, job, mine.result);
  }
  const b = await backupStatus(ctx, id, userId);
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
      result: { text: `The backup failed: ${b.error ?? 'unknown reason'}`, isError: true },
    };
  return {
    ...base,
    status: 'working',
    message: b.status === 'queued' ? 'Waiting to start' : 'Backing up',
  };
}

async function fromJob(ctx: Ctx, job: Job, result: JobResult): Promise<WorkStatus> {
  const base = {
    id: job.id,
    createdAt: job.createdAt,
    updatedAt: job.finishedAt ?? new Date().toISOString(),
    ...(job.progress !== undefined ? { progress: job.progress } : {}),
  };
  if (job.status === 'done') {
    let text = `${job.label}: done.`;
    // (the edition may have been removed since)
    if (result?.editionId) text = await addedText(ctx, result as LibraryResult).catch(() => text);
    else if (result?.added) text = await scanText(ctx, result as ScanResult);
    return { ...base, status: 'completed', message: job.label, result: { text, isError: false } };
  }
  if (job.status === 'failed')
    return {
      ...base,
      status: 'completed',
      message: job.label,
      result: { text: `${job.label} failed: ${job.error ?? 'unknown reason'}`, isError: true },
    };
  if (job.status === 'cancelled') return { ...base, status: 'cancelled', message: 'Stopped' };
  return {
    ...base,
    status: 'working',
    message: job.status === 'queued' ? `${job.label} (waiting to start)` : job.label,
  };
}

class JobTaskStore implements TaskStore {
  constructor(private ctx: Ctx) {}

  /** The tool has already made the job; a task is a view of it, so it's durable from the start. */
  async create(p: CreateTaskParams): Promise<Task> {
    const id = p.context?.workId;
    const w =
      p.principal && typeof id === 'string' ? await workStatus(this.ctx, id, p.principal) : null;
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
    const w = access?.principal ? await workStatus(this.ctx, taskId, access.principal) : null;
    if (!w) return undefined;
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
        content: [{ type: 'text', text: w.result!.text }],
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
    const w = access?.principal ? await workStatus(this.ctx, taskId, access.principal) : null;
    if (!w) return false;
    // Only additions that haven't started can be stopped; anything else runs to its end.
    await cancelLibraryJob(this.ctx, taskId).catch(() => undefined);
    return true;
  }
}

export const principalOf = (ctx: ServerContext): string | undefined => {
  const id = ctx.http?.authInfo?.extra?.userId;
  return typeof id === 'string' ? id : undefined;
};

export const tasksExtension = (ctx: Ctx) =>
  new TasksExtension(new JobTaskStore(ctx), {
    principal: principalOf,
    defaultTtlMs: null,
    defaultPollIntervalMs: POLL_MS,
  });
