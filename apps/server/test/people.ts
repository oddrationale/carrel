/**
 * For tests: the people on a server, and contexts that work for them. Every person here is made up.
 */
import { randomUUID } from 'node:crypto';
import { hashPassword, hashToken, newToken } from '../src/lib/auth.js';
import { forPerson, type AppCtx, type PersonCtx, type SystemCtx } from '../src/services/context.js';
import { personById } from '../src/services/people.js';
import { asSystem } from '../src/services/system-viewer.js';
import { createAccessToken } from '../src/services/tokens.js';

/** Someone who does it themselves, signed in. */
export const IN_A_TEST = { kind: 'app', session: 'in a test' } as const;

/** For what the worker does. */
export const system = (app: AppCtx): SystemCtx => asSystem(app, 'repairs');

export interface TestPerson {
  id: string;
  name: string;
  email: string;
  ctx: PersonCtx;
  /** Signed in: a session, as an app sends it */
  session: string;
  /** Agents acting for them */
  readToken: string;
  writeToken: string;
}

/** The context of the person who set the server up. */
export async function owner(app: AppCtx): Promise<PersonCtx> {
  const [u] = await app.sql<{ id: string }[]>`select id from users where role = 'owner'`;
  return forPerson(app, (await personById(app, u!.id))!, IN_A_TEST);
}

/** Hashing a password takes a moment on purpose, so each name's is worked out once. */
const hashes = new Map<string, Promise<string>>();

/** An account. The first one runs the server, as it does after setting it up. */
export async function addAccount(app: AppCtx, name: string): Promise<string> {
  const id = randomUUID();
  let hash = hashes.get(name);
  if (!hash) hashes.set(name, (hash = hashPassword(randomUUID())));
  await app.sql`insert into users (id, name, email, password_hash, role)
    values (${id}::uuid, ${name}, ${`${name.toLowerCase()}@example.test`}, ${await hash},
      case when exists (select 1 from users) then 'member' else 'owner' end)`;
  return id;
}

/** Someone who has an account, signed in, and with an agent of each kind. */
export async function withAccess(app: AppCtx, id: string): Promise<TestPerson> {
  const person = (await personById(app, id))!;
  const ctx = forPerson(app, person, IN_A_TEST);
  const session = newToken();
  await app.sql`insert into sessions (user_id, token_hash, kind)
    values (${id}::uuid, ${hashToken(session)}, 'device')`;
  const token = async (scope: 'read' | 'write') =>
    (await createAccessToken(ctx, { name: `${person.name}, ${scope}`, scope })).token;
  return {
    id,
    name: person.name,
    email: person.email,
    ctx,
    session,
    readToken: await token('read'),
    writeToken: await token('write'),
  };
}
