/** Starts a throwaway Postgres for the tests, and prepares one migrated template database. */
import postgres from 'postgres';
import type { TestProject } from 'vite-plus/test/node';
import { loadConfig } from '../src/config.js';
import { runMigrations } from '../src/db/index.js';
import { startPostgres } from './postgres.js';

declare module 'vitest' {
  export interface ProvidedContext {
    dbUrl: string;
    templateDb: string;
  }
}

export default async function setup(project: TestProject) {
  let dbUrl = process.env.TEST_DATABASE_URL;
  let stop: (() => void) | undefined;
  if (!dbUrl) {
    const db = await startPostgres(`carrel-dev-test-pg-${process.pid}`, { inMemory: true });
    dbUrl = db.url;
    stop = db.stop;
  }
  // Test files copy this database instead of each running every migration.
  const templateDb = `carrel_template_${process.pid}`;
  const admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
  const teardown = async () => {
    // A server of one's own goes altogether; in one that was given, only the template is ours.
    if (stop) stop();
    else await admin.unsafe(`drop database if exists ${templateDb} with (force)`).catch(() => {});
    await admin.end({ timeout: 5 }).catch(() => {});
  };
  try {
    await admin.unsafe(`drop database if exists ${templateDb} with (force)`);
    await admin.unsafe(`create database ${templateDb}`);
    const url = new URL(dbUrl);
    url.pathname = `/${templateDb}`;
    await runMigrations(url.toString(), loadConfig({}).migrationsDir);
  } catch (e) {
    await teardown();
    throw e;
  }

  project.provide('dbUrl', dbUrl);
  project.provide('templateDb', templateDb);
  return teardown;
}
