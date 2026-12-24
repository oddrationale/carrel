import type postgres from 'postgres';
import type { Config } from '../config.js';
import type { EventHub } from '../lib/events.js';
import type { Mailer } from './mail.js';
import type { OpenStreams } from './open-streams.js';
import type { TokenIdentity } from './tokens.js';

/**
 * What the process has: the database, settings, live updates and the job queue. It says nothing about
 * for whom something is done, so code that only has this can't ask for anyone's books: services that
 * read or change the library take a `Ctx`. A service that takes an `AppCtx` works on rows its caller has
 * already checked (moving a book's files, writing book.json), or on what comes before knowing who asks
 * (signing in, checking a token). test/access-declared.test.ts keeps the list of those.
 */
export interface AppCtx {
  sql: postgres.Sql;
  config: Config;
  hub?: EventHub;
  /** What is being sent or received now; the server has it. */
  streams?: OpenStreams;
  /** Sends email; the server has it when that is set up. */
  mailer?: Mailer;
  /** What setting up a new server asks for. A new one at each start. */
  setupCode?: string;
  /** pg-boss sender (server enqueues scans); set when available */
  enqueue?: (
    name: string,
    data: object,
    /** `priority`: higher goes first; 0 when left out */
    opts?: { singletonKey?: string; priority?: number },
  ) => Promise<string | null>;
}

/** owner: runs the server (sources, scans, backups, people). It says nothing about whose books someone sees. */
export type Role = 'owner' | 'member';

/**
 * Who does it for a person. It decides whether they still have to be asked (services/effects.ts):
 * - app: they do it themselves, signed in (`session` is its row's id). The app asked them.
 * - token: an agent or a script, with a token or connection of theirs.
 * - server: Carrel itself, for something they asked for before. It may not start what they have to be asked about.
 */
export type By =
  | { kind: 'app'; session: string }
  | { kind: 'token'; token: TokenIdentity; client?: string | undefined }
  | { kind: 'server'; task: 'setup' | 'job' | 'announce' | 'scan' | 'leaving' };

/** Somebody signed in, or an agent or link acting for them. */
export interface PersonViewer {
  kind: 'person';
  userId: string;
  role: Role;
  by: By;
}

declare const system: unique symbol;
/** Work for nobody in particular, which sees everything. Only `asSystem` (system-viewer.ts) makes one. */
export interface SystemViewer {
  kind: 'system';
  /** What it's for, e.g. "scan" */
  task: string;
  readonly [system]: true;
}

export type Viewer = PersonViewer | SystemViewer;

/** The process, and for whom it works. What the viewer may see and change is decided in access.ts. */
export interface Ctx extends AppCtx {
  viewer: Viewer;
}
/** For what only makes sense for a person: places, cards, shelves, settings, and any answer to a request. */
export interface PersonCtx extends AppCtx {
  viewer: PersonViewer;
}
/** For work on the whole server, which no request may start directly. */
export interface SystemCtx extends AppCtx {
  viewer: SystemViewer;
}

export function forPerson(app: AppCtx, person: { id: string; role: Role }, by: By): PersonCtx {
  return { ...app, viewer: { kind: 'person', userId: person.id, role: person.role, by } };
}

/**
 * Runs inside the work's transaction, once nothing else can change what the work is about and before it changes
 * anything. It throws when the work may not go on: an agent's person has to hear something first (mcp/agree.ts).
 */
export type Check = (now: PersonCtx) => Promise<void>;
