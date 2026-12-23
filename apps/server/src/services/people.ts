/** The people on this server, and what they are to it. */
import type { AppCtx, Role } from './context.js';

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
