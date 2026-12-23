/** Starts a throwaway Postgres for the tests, unless TEST_DATABASE_URL is set. */
import type { TestProject } from 'vite-plus/test/node';
import { startPostgres } from './postgres.js';

declare module 'vitest' {
  export interface ProvidedContext {
    dbUrl: string;
  }
}

export default async function setup(project: TestProject) {
  if (process.env.TEST_DATABASE_URL) {
    project.provide('dbUrl', process.env.TEST_DATABASE_URL);
    return;
  }
  const db = await startPostgres(`carrel-dev-test-pg-${process.pid}`);
  project.provide('dbUrl', db.url);
  return db.stop;
}
