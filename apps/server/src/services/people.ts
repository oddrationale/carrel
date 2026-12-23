/** The people on this server, and what they are to it. */
import type postgres from 'postgres';
import type { AppCtx, Role } from './context.js';

export interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
}

/** Someone's role, for a query on `users u`. The first person set the server up and runs it. */
export const roleOf = (sql: postgres.Sql) => sql`
  (case when u.id = (select first.id from users first order by first.created_at, first.id limit 1)
    then 'owner' else 'member' end)`;

/** Who a job or a task runs for; null when they're gone. */
export async function personById(app: AppCtx, id: string): Promise<Person | null> {
  const [u] = await app.sql<Person[]>`
    select u.id, u.name, u.email, ${roleOf(app.sql)} as role from users u where u.id = ${id}::uuid`;
  return u ?? null;
}
