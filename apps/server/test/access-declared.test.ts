/**
 * That everything says for whom it works: each route and agent tool declares what it needs, services take
 * a viewer, and the ways around that are few and known.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vite-plus/test';
import { McpServer, type ToolAnnotations } from '@modelcontextprotocol/server';
import { createApp } from '../src/api/app.js';
import { loadConfig } from '../src/config.js';
import { toolNeeds, type ToolEnv } from '../src/mcp/env.js';
import { registerAccountTools } from '../src/mcp/account-tools.js';
import { registerBookTools } from '../src/mcp/book-tools.js';
import { registerReadTools } from '../src/mcp/read-tools.js';
import { registerServerTools } from '../src/mcp/server-tools.js';
import { registerSharingTools } from '../src/mcp/sharing-tools.js';
import { registerStudyTools } from '../src/mcp/study-tools.js';
import { registerWriteTools } from '../src/mcp/write-tools.js';
import { libraryHome } from '../src/services/books.js';
import { checkRunsServer, inLibrary } from '../src/services/access.js';
import type { AppCtx, Ctx, SystemViewer } from '../src/services/context.js';
import { emptyOldTrash } from '../src/services/trash.js';
import { TOOLS } from './access-samples.js';
import { system } from './people.js';
import { routesOf } from './routes-of.js';

// (Never connects: nothing here asks the database.)
const app: AppCtx = {
  sql: postgres('postgres://nobody@127.0.0.1:1/none', { max: 1 }),
  config: { ...loadConfig({}), publicUrl: 'https://carrel.test' },
};
afterAll(() => app.sql.end());

const SRC = path.join(import.meta.dirname, '../src');
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts'))
  .map((f) => ({ file: f, text: readFileSync(path.join(SRC, f), 'utf8') }));

describe('routes', () => {
  const routes = routesOf(createApp(app));

  it('all say what they need', () => {
    expect(routes.length).toBeGreaterThan(95);
    expect(routes.filter((r) => !r.needs).map((r) => r.key)).toEqual([]);
  });

  it('are open to anyone only when listed here', () => {
    expect(routes.filter((r) => r.needs?.who === 'anyone').map((r) => r.key)).toEqual([
      'GET /healthz',
      'POST /auth/login/email',
      'POST /auth/login/email/code',
      'POST /auth/invitation',
      'POST /auth/invitation/email',
      'POST /auth/invitation/accept',
      'GET /status',
      'POST /setup',
      'POST /auth/login',
      'POST /auth/code',
      'GET /.well-known/oauth-protected-resource',
      'GET /.well-known/oauth-protected-resource/mcp',
      'GET /.well-known/oauth-authorization-server',
      'GET /oauth/authorize',
      'POST /oauth/token',
      'ALL /oauth/*',
      'ALL /.well-known/*',
      'GET /api/openapi.json',
      'ALL /api/*',
      'GET /reader',
      'GET /reader/*',
      'GET /*',
    ]);
  });

  it('take the sign-in from the address, or a link, only when listed here', () => {
    const inUrl = routes.filter((r) => r.needs?.sessionInUrl).map((r) => r.key);
    expect(inUrl.sort()).toEqual([
      'GET /books/:id/cover',
      'GET /editions/:id',
      'GET /editions/:id/alignment',
      'GET /editions/:id/audio',
      'GET /editions/:id/toc',
      'GET /editions/:id/transcript',
      'GET /editions/:id/work-file',
      'GET /events',
      'GET /files/:id',
    ]);
    const links = routes.filter((r) => r.needs?.link).map((r) => `${r.key} ${r.needs!.link}`);
    expect(links.sort()).toEqual([
      'GET /books/:id/cover cover',
      'GET /derived/:id/content content',
      'GET /editions/:id/work-file work',
      'GET /files/:id file',
      'GET /uploads/:upload upload',
      'POST /uploads upload',
      'POST /uploads/:upload/finish upload',
      'POST /uploads/start upload',
      'PUT /uploads/:upload upload',
    ]);
  });

  it('never let a token remove a book, change who sees one, change settings or make tokens', () => {
    const closed =
      /^(\w+ \/(settings|access-tokens|trash|auth|oauth|people|invitations)\b|DELETE \/(books|editions|derived|sources)|\w+ \/(books|editions)\/(:id\/)?(sharing|hiding)$)/;
    for (const r of routes.filter((x) => closed.test(x.key) && x.needs?.who !== 'anyone'))
      expect(r.needs!.token, r.key).toBe('never');
    expect(routes.filter((r) => /shar|hid/.test(r.path)).map((r) => r.key)).toEqual([
      'PUT /books/sharing',
      'PUT /editions/:id/sharing',
      'PUT /editions/:id/hiding',
    ]);
  });
});

describe('agent tools', () => {
  const tools = (role: 'owner' | 'member', scope: 'read' | 'write') => {
    const seen = new Map<string, { annotations?: ToolAnnotations }>();
    const server = new McpServer({ name: 'test', version: '1' });
    server.registerTool = ((name: string, spec: object) => void seen.set(name, spec)) as never;
    const viewer = { kind: 'person' as const, userId: 'someone', role };
    const env = { ctx: { ...app, viewer }, who: { scope }, agent: 'test', server } as ToolEnv;
    registerReadTools(env);
    registerWriteTools(env);
    registerBookTools(env);
    registerSharingTools(env);
    registerStudyTools(env);
    registerAccountTools(env);
    registerServerTools(env);
    return seen;
  };
  const names = (role: 'owner' | 'member', scope: 'read' | 'write') =>
    [...tools(role, scope).keys()].sort();

  it('all say what they need, and are only offered to whom may use them', () => {
    const all = names('owner', 'write');
    expect([...toolNeeds.keys()].sort()).toEqual(all);
    const read = all.filter((n) => toolNeeds.get(n)!.token === 'read');
    expect(names('owner', 'read')).toEqual(read);
    expect(names('member', 'read')).toEqual(read);
    expect(all.filter((n) => !names('member', 'write').includes(n))).toEqual([
      'add_source_folder',
      'back_up',
      'list_people',
      'list_source_folders',
      'remove_person',
      'remove_source_folder',
      'scan_library',
    ]);
    // access.test.ts uses every one of them as someone else.
    expect(Object.keys(TOOLS).sort()).toEqual(all);
  });

  it('say what they do, all four labels, and the truth', () => {
    const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const;
    const kinds: Record<'looks' | 'adds' | 'replaces', string[]> = {
      looks: [],
      adds: [],
      replaces: [],
    };
    for (const [name, { annotations: a }] of tools('owner', 'write')) {
      for (const h of HINTS) expect(a?.[h], `${name} doesn’t say its ${h}`).toBeTypeOf('boolean');
      if (!a!.readOnlyHint) expect(toolNeeds.get(name)!.token, name).toBe('write');
      kinds[a!.readOnlyHint ? 'looks' : a!.destructiveHint ? 'replaces' : 'adds'].push(name);
      // Something that only looks is never both.
      if (a!.readOnlyHint) expect([a!.destructiveHint, a!.idempotentHint]).toEqual([false, true]);
    }
    // Read only says “your books, notes, shelves and cards”. What else there is to look at takes Full access.
    expect(kinds.looks.filter((n) => toolNeeds.get(n)!.token === 'write').sort()).toEqual([
      'account_overview',
      'list_needs_a_look',
      'list_people',
      'list_recent_changes',
      'list_source_folders',
      'list_trash',
    ]);
    // By the specification, “not destructive” means that it only adds. A tool that changes, moves or takes away
    // what was there belongs in `replaces`, and one that keeps what was there says so where it's registered.
    expect(kinds.adds.sort()).toEqual([
      'add_book',
      'add_cards',
      'add_chapter_audio',
      'add_edition',
      'add_read_along',
      'add_to_shelf',
      'add_transcript',
      'create_shelf',
      'create_upload_link',
      'grade_card',
      'save_notes',
      'scan_library',
      'update_notes',
    ]);
    expect(kinds.replaces.sort()).toEqual([
      'add_source_folder',
      'back_up',
      'delete_cards',
      'delete_for_good',
      'delete_notes',
      'delete_shelf',
      'move_into_book',
      'move_to_trash',
      'remove_edition',
      'remove_from_shelf',
      'remove_person',
      'remove_replaced_audio',
      'remove_source_folder',
      'rename_shelf',
      'restore_from_trash',
      'separate_edition',
      'set_book_sharing',
      'set_edition_sharing',
      'set_place',
      'settle_needs_a_look',
      'stop_job',
      'undo_last_review',
      'update_book',
      'update_card',
      'update_edition',
      'update_settings',
    ]);
  });
});

describe('agent tools that can’t be undone or that others notice', () => {
  const env = (seen: Map<string, any>) =>
    ({
      ctx: { ...app, viewer: { kind: 'person', userId: 'someone', role: 'owner' } },
      who: { scope: 'write' },
      agent: 'test',
      server: { registerTool: (name: string, spec: object) => void seen.set(name, spec) },
    }) as unknown as ToolEnv;

  it('say what to tell the user and wait for a yes, also where the user turned asking off', () => {
    const seen = new Map<string, any>();
    for (const register of [
      registerReadTools,
      registerWriteTools,
      registerBookTools,
      registerSharingTools,
      registerStudyTools,
      registerAccountTools,
      registerServerTools,
    ])
      register(env(seen));
    const asks = [...seen].filter(([, s]) => s._meta?.['anthropic/requiresUserInteraction']);
    expect(asks.map(([name]) => name).sort()).toEqual([
      'delete_cards',
      'delete_for_good',
      'delete_notes',
      'remove_edition',
      'remove_person',
      'remove_replaced_audio',
      'set_book_sharing',
      'set_edition_sharing',
    ]);
    for (const [name, s] of asks) {
      expect(s.description, name).toMatch(/[Ff]irst tell the user .*wait for their yes/);
      expect(s.description, name).toMatch(/undo|undone/);
      expect(Object.keys(s.inputSchema.shape), name).toContain('code');
      expect(s.annotations.destructiveHint, name).toBe(true);
    }
  });
});

describe('the viewer', () => {
  it('can’t be left out', () => {
    // Never called: these must not compile. (@ts-expect-error fails the type check when one does.)
    const mistakes = [
      // @ts-expect-error -- nobody said for whom
      () => libraryHome(app),
      // @ts-expect-error -- nobody said for whom
      () => inLibrary(app, 'b'),
      // @ts-expect-error -- a person's home, not the system's
      () => libraryHome(system(app)),
      // @ts-expect-error -- not for a person
      (c: Ctx) => emptyOldTrash(c),
      // @ts-expect-error -- only asSystem makes one
      (): SystemViewer => ({ kind: 'system', task: 'scan' }),
    ];
    expect(mistakes).toHaveLength(5);
  });

  it('is the system only for the worker and the command line', () => {
    const users = sources.filter((s) => s.text.includes('system-viewer.js')).map((s) => s.file);
    expect(users.sort()).toEqual(['index.ts', 'worker/index.ts']);
    expect(() => checkRunsServer(system(app))).not.toThrow();
  });

  it('is asked for by every service that isn’t on this list', () => {
    const found = sources
      .filter((s) => /^(services|worker)\//.test(s.file))
      .flatMap((s) =>
        [
          ...s.text.matchAll(/^export (?:async )?(?:function|const) (\w+)[^{;]*?\bapp: AppCtx/gm),
        ].map((m) => `${path.basename(s.file, '.ts')}.${m[1]}`),
      );
    expect(found.sort()).toEqual(
      [
        // Before it's known who asks.
        'oauth.checkOAuthToken',
        'oauth.describeRequest',
        'oauth.tokenRequest',
        'people.personById',
        'people.isHere',
        'invitations.acceptInvitation',
        'invitations.lookAtInvitation',
        'email-codes.anyoneByEmail',
        'email-codes.makeEmailCode',
        'email-codes.personByEmail',
        'email-codes.provesAddress',
        'email-codes.signInWithEmailCode',
        'sign-in.checkSession',
        'sign-in.needPasswords',
        'sign-in.passwordsOn',
        'sign-in.passwordsSetOff',
        'sign-in.passwordsWork',
        'sign-in.redeemCode',
        'sign-in.unexpired',
        'sign-in.useCode',
        'tokens.checkAccessToken',
        'tokens.checkLink',
        'tokens.rememberClient',
        'tokens.signLink',
        'tokens.signSessionLink',
        'tokens.touch',
        // On a row the caller has checked.
        'catalog.deleteBook',
        'library.clearRemovedFolder',
        'sources.overlapping',
        'context.forPerson',
        'file-moves.movingFiles',
        'import.forgetTries',
        'import.writeCovers',
        'library.moveBookFolder',
        'library.removeBookFolder',
        'library.writeBookJson',
        'sources.announceJob',
        'uploads.discardUpload',
        // About the server's settings and folders, not anyone's books.
        'backups.failInterrupted',
        'oauth.issuerOf',
        'oauth.mcpUrlOf',
        'oauth.oauthAvailable',
        'skills.listSkills',
        'skills.skillCatalog',
        'skills.skillsZip',
        'storage.libraryBucket',
        'storage.needBucket',
        'uploads.uploadDirOf',
        // Where a viewer is made.
        'index.startWorker',
        'system-viewer.asSystem',
      ].sort(),
    );
  });

  it('shares only in the app, or by the tools that ask first', () => {
    const users = sources.filter((s) => /\bsharing\.js['"]/.test(s.text)).map((s) => s.file);
    expect(users.sort()).toEqual(['api/library-routes.ts', 'mcp/sharing-tools.ts']);
    const setters = sources
      .filter(
        (s) =>
          s.file !== 'db/schema.ts' &&
          /set (?:shared_at|hidden_at) = (?!null)|(?:shared|hidden)At:/.test(s.text),
      )
      .map((s) => s.file);
    expect(setters.sort()).toEqual(['services/sharing.ts']);
  });

  it('isn’t gone around: routes and tools leave the database to the services', () => {
    const direct = sources
      .filter((s) => /^(api|mcp)\//.test(s.file) && /\bsql(<[^`]*>)?`/.test(s.text))
      .map((s) => s.file);
    // Signing in, and whether the database is up.
    expect(direct.sort()).toEqual(['api/app.ts', 'api/auth.ts']);
  });
});
