/** For tests: every route of the app, with what it needs. */
import type { createApp } from '../src/api/app.js';
import { API, needsOf, type Needs } from '../src/api/needs.js';

export interface Declared {
  method: string;
  /** As registered: /api/v1/books/:id */
  path: string;
  /** Method and path without /api/v1, for the API's own routes */
  key: string;
  needs?: Needs;
}

export function routesOf(app: ReturnType<typeof createApp>): Declared[] {
  // A handler takes the request; middleware, validators and declarations also take `next`.
  return app.routes
    .filter((r) => r.handler.length < 2)
    .map((r) => {
      const needs = app.routes
        .filter((o) => o.method === r.method && o.path === r.path)
        .map((o) => needsOf(o.handler))
        .find((n) => n);
      const at = r.path.startsWith(API) ? r.path.slice(API.length - 1) : r.path;
      return { method: r.method, path: r.path, key: `${r.method} ${at}`, ...(needs && { needs }) };
    });
}
