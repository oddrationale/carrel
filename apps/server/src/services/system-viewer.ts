import type { AppCtx, SystemCtx, SystemViewer } from './context.js';

export type SystemTask =
  | 'scan'
  | 'jobs'
  | 'backups'
  | 'clean-up'
  | 'repairs'
  | 'storage'
  | 'sign-in';

/**
 * A context that sees and may change everything, for work that runs for no person: scans, backups,
 * clean-up. Never use it to answer someone. Only the worker and the command line may import this file
 * (test/access-declared.test.ts checks).
 */
export function asSystem(app: AppCtx, task: SystemTask): SystemCtx {
  return { ...app, viewer: { kind: 'system', task } as SystemViewer };
}
