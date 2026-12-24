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
import { PreviewRequest } from '@carrel/shared';
import { API } from '../src/api/needs.js';
import { loadConfig } from '../src/config.js';
import { callFirst } from '../src/mcp/agree.js';
import { toolNeeds, type ToolEnv } from '../src/mcp/env.js';
import { registerBookTools } from '../src/mcp/book-tools.js';
import { registerReadTools } from '../src/mcp/read-tools.js';
import { registerSharingTools } from '../src/mcp/sharing-tools.js';
import { registerWriteTools } from '../src/mcp/write-tools.js';
import { libraryHome } from '../src/services/books.js';
import { checkRunsServer, inLibrary } from '../src/services/access.js';
import type { AppCtx, Ctx, SystemViewer } from '../src/services/context.js';
import { emptyOldTrash } from '../src/services/trash.js';
import { SAMPLED_TOOLS } from './access-samples.js';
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
  const server = createApp(app);
  const routes = routesOf(server);

  it('all say what they need', () => {
    expect(routes.length).toBeGreaterThan(95);
    expect(routes.filter((r) => !r.needs).map((r) => r.key)).toEqual([]);
  });

  it('publishes what every API operation does and who can call it', async () => {
    type OpenAPI = ReturnType<typeof server.getOpenAPI31Document>;
    const response = await server.request('/api/openapi.json');
    expect(response.status).toBe(200);
    const spec = (await response.json()) as OpenAPI;
    const versioned = routes.filter((route) => route.path.startsWith(API));
    const keys = Object.entries(spec.paths ?? {}).flatMap(([path, item]) =>
      Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`),
    );
    const ids = new Set<string>();
    const seen = [];
    for (const { method, path, needs } of versioned) {
      const template = path.replace(/:([^/]+)/g, '{$1}');
      const verb = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
      const key = `${method} ${template}`;
      seen.push(key);
      const operation = spec.paths?.[template]?.[verb];
      expect(operation, key).toBeDefined();
      const { operationId, summary, security, responses, 'x-carrel': details } = operation!;
      expect(operationId, key).toMatch(/^[a-z][a-zA-Z0-9]+$/);
      expect(ids.has(operationId!), key).toBe(false);
      ids.add(operationId!);
      expect(summary, key).toMatch(/^\S[^\r\n]*$/);
      expect(['read', 'add', 'change', 'delete'], key).toContain(details?.effect);
      expect(details?.idempotent, key).toBeTypeOf('boolean');
      expect(needs, key).toBeDefined();
      expect(details?.access, key).toEqual(needs);

      if (details.effect === 'read') expect(details.idempotent, key).toBe(true);
      else expect(needs!.token, key).not.toBe('read');
      if (details.peopleOnly !== false) {
        expect(details.peopleOnly, key).toMatch(/^\S[^\r\n]*$/);
        expect(needs!.token, key).toBe('never');
        expect(needs!.link, key).toBeUndefined();
      }

      const schemes: string[] = [];
      if (needs!.who !== 'anyone') {
        schemes.push('sessionCookie', 'sessionBearer');
        if (needs!.token !== 'never') schemes.push('accessToken');
        if (needs!.link) schemes.push('signedLinkQuery', 'signedLinkHeader');
        if (needs!.sessionInUrl) schemes.push('legacySessionQuery');
        expect(responses?.[401], key).toBeDefined();
      }
      expect(security, key).toEqual(schemes.map((name) => ({ [name]: [] })));
      if (path !== '/api/v1/status') expect(responses?.[426], key).toBeDefined();
    }
    expect(seen.sort()).toEqual(keys.sort());
    expect(spec.components?.securitySchemes).toEqual({
      sessionCookie: expect.objectContaining({
        type: 'apiKey',
        in: 'cookie',
        name: 'carrel_session',
      }),
      sessionBearer: expect.objectContaining({ type: 'http', scheme: 'bearer' }),
      accessToken: expect.objectContaining({ type: 'http', scheme: 'bearer' }),
      signedLinkQuery: expect.objectContaining({ type: 'apiKey', in: 'query', name: 'k' }),
      signedLinkHeader: expect.objectContaining({
        type: 'apiKey',
        in: 'header',
        name: 'X-Carrel-Link',
      }),
      legacySessionQuery: expect.objectContaining({ type: 'apiKey', in: 'query', name: 't' }),
    });

    const at = (path: string) => spec.paths?.[`/api/v1${path}`];
    expect(at('/auth/invitation')?.post?.['x-carrel']).toMatchObject({
      effect: 'read',
      idempotent: true,
      peopleOnly: expect.any(String),
    });
    expect(at('/backups/{id}/download')?.get?.['x-carrel']).toMatchObject({
      effect: 'read',
      peopleOnly: expect.any(String),
    });
    expect(at('/books/sharing')?.put?.['x-carrel']).toMatchObject({
      effect: 'delete',
      peopleOnly: false,
    });
    expect(at('/editions/{id}/transcript')?.put?.['x-carrel']).toMatchObject({
      effect: 'add',
      idempotent: false,
    });
    expect(at('/uploads/{upload}/finish')?.post?.['x-carrel']).toMatchObject({
      effect: 'change',
      idempotent: true,
    });
    expect(at('/shelves/{id}/books')?.post?.responses?.[409]).toMatchObject({
      description: expect.stringContaining('not_shared'),
    });
    expect(at('/files/{id}')?.get?.responses?.[502]).toMatchObject({
      description: expect.stringContaining('storage_error'),
    });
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

  it('take the mark of a preview wherever they say so, and nowhere else', () => {
    const spec = server.getOpenAPI31Document({
      openapi: '3.1.0',
      info: { title: '', version: '' },
    });
    const operations: any[] = Object.values(spec.paths ?? {}).flatMap((i) => Object.values(i!));
    const takes = operations.filter((o) => o['x-carrel'].access.mark);
    const ids = (some: any[]): string[] => some.map((o) => String(o.operationId)).sort();
    expect(ids(takes)).toEqual(PreviewRequest.options.map((o) => o.shape.operation.value).sort());
    const agreed = expect.objectContaining({ name: 'Carrel-Agreed', in: 'header' });
    for (const o of takes) {
      expect(o.parameters, o.operationId).toContainEqual(agreed);
      expect(o.responses[409], o.operationId).toBeDefined();
      expect(o['x-carrel'].access.token, o.operationId).toBe('write');
    }
    // A token removes nothing else for good. (A shelf only lets go of a book: the book stays. A new version or title
    // of notes that others read is agreed to, and removes nothing.)
    const removes = operations.filter(
      (o) => o['x-carrel'].effect === 'delete' && o['x-carrel'].access.token !== 'never',
    );
    expect(ids(removes)).toEqual(
      [
        ...ids(takes).filter(
          (id) => !['restoreBook', 'addDerivedVersion', 'updateDerivedItem'].includes(id),
        ),
        'removeBookFromShelf',
      ].sort(),
    );
  });

  it('never let a token empty the trash, change settings or make tokens', () => {
    const closed =
      /^(\w+ \/(settings|access-tokens|auth|oauth|people|invitations)\b|DELETE \/(trash$|derived|sources))/;
    for (const r of routes.filter((x) => closed.test(x.key) && x.needs?.who !== 'anyone'))
      expect(r.needs!.token, r.key).toBe('never');
  });

  it('let a token change who sees something only once the person agreed', () => {
    const sharing = routes.filter((r) => /shar|hid/.test(r.path));
    expect(sharing.map((r) => r.key)).toEqual([
      'PUT /books/sharing',
      'PUT /editions/:id/sharing',
      'PUT /editions/:id/hiding',
      'PUT /derived/:id/sharing',
      'PUT /derived/:id/hiding',
    ]);
    for (const r of sharing) expect(r.needs, r.key).toMatchObject({ token: 'write', mark: true });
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
      'back_up',
      'scan_library',
    ]);
    // access.test.ts uses every one of them as someone else.
    expect(SAMPLED_TOOLS.toSorted()).toEqual(all);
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
      'list_needs_a_look',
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
      'save_notes',
      'scan_library',
      'update_notes',
    ]);
    expect(kinds.replaces.sort()).toEqual([
      'back_up',
      'delete_for_good',
      'delete_shelf',
      'move_into_book',
      'move_to_trash',
      'remove_edition',
      'remove_from_shelf',
      'remove_replaced_audio',
      'rename_shelf',
      'restore_from_trash',
      'separate_edition',
      'set_book_sharing',
      'set_edition_sharing',
      'settle_needs_a_look',
      'stop_job',
      'update_book',
      'update_card',
      'update_edition',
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
    ])
      register(env(seen));
    const asks = [...seen].filter(([, s]) => s._meta?.['anthropic/requiresUserInteraction']);
    expect(asks.map(([name]) => name).sort()).toEqual([
      'delete_for_good',
      'remove_edition',
      'remove_replaced_audio',
      'set_book_sharing',
      'set_edition_sharing',
    ]);
    for (const [name, s] of asks) {
      expect(s.description, name).toContain(callFirst);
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

  it('shares only by the service that asks first', () => {
    const users = sources.filter((s) => /\bsharing\.js['"]/.test(s.text)).map((s) => s.file);
    expect(users.sort()).toEqual([
      'api/library-routes.ts',
      'mcp/sharing-tools.ts',
      'services/preview.ts',
    ]);
    const setters = sources
      .filter(
        (s) =>
          s.file !== 'db/schema.ts' &&
          /set (?:shared_at|hidden_at) = (?!null)|(?:shared|hidden)At:/.test(s.text),
      )
      .map((s) => s.file);
    // (Joining books hides what would otherwise come to be seen by others, and never shows anything.)
    expect(setters.sort()).toEqual(['services/move-editions.ts', 'services/sharing.ts']);
  });

  it('isn’t gone around: routes and tools leave the database to the services', () => {
    const direct = sources
      .filter((s) => /^(api|mcp)\//.test(s.file) && /\bsql(<[^`]*>)?`/.test(s.text))
      .map((s) => s.file);
    // Signing in, and whether the database is up.
    expect(direct.sort()).toEqual(['api/app.ts', 'api/auth.ts']);
  });
});
