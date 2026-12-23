/** The people on this server, and what they are to it. */
import type { AppCtx, Role, SystemCtx } from './context.js';

export interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
}

/** Who a job or a task runs for; null when they're gone. */
export async function personById(app: AppCtx, id: string): Promise<Person | null> {
  const [u] = await app.sql<Person[]>`
    select u.id, u.name, u.email, u.role from users u where u.id = ${id}::uuid`;
  return u ?? null;
}

/** By email, or whoever runs the server. For the command line. */
export async function findPerson(ctx: SystemCtx, email?: string): Promise<Person | null> {
  const [u] = await ctx.sql<Person[]>`
    select id, name, email, role from users
    where ${email ? ctx.sql`lower(email) = ${email.trim().toLowerCase()}` : ctx.sql`role = 'owner'`}`;
  return u ?? null;
}
