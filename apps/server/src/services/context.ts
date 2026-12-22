import type postgres from 'postgres';
import type { Config } from '../config.js';
import type { EventHub } from '../lib/events.js';
import type { LibrarianRuns } from './librarian/runs.js';

export interface Ctx {
  sql: postgres.Sql;
  config: Config;
  hub?: EventHub;
  /** The librarian's replies being written (set by its routes) */
  librarian?: LibrarianRuns;
  /** pg-boss sender (server enqueues scans); set when available */
  enqueue?: (
    name: string,
    data: object,
    opts?: { singletonKey?: string },
  ) => Promise<string | null>;
}
