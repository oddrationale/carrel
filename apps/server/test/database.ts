/**
 * For tests: a database of one test file's own, on the server global-setup.ts started.
 */
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import postgres from 'postgres';
import { inject } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { connect, type Database } from '../src/db/index.js';
import { migrateUpTo } from './old-library.js';

export function ownDatabase(name: string, { empty = false } = {}) {
  const db = `carrel_${name.replaceAll('-', '_')}_${process.pid}`;
  const url = new URL(inject('dbUrl'));
  url.pathname = `/${db}`;
  const admin = postgres(inject('dbUrl'), { max: 1, onnotice: () => {} });
  const remove = () => admin.unsafe(`drop database if exists ${db} with (force)`);
  return {
    url: url.toString(),
    /** Makes it anew: with every migration applied, or `empty` */
    async create() {
      await remove();
      const template = empty ? '' : ` template ${inject('templateDb')}`;
      await admin.unsafe(`create database ${db}${template}`);
    },
    async drop() {
      await remove();
      await admin.end();
    },
  };
}

/** For the tests of a migration: a server as an earlier version left it. */
export function oldServer(name: string) {
  const own = ownDatabase(name, { empty: true });
  const root = mkdtempSync(path.join(tmpdir(), `carrel-${name}-`));
  let db: Database | undefined;
  let n = 0;
  const to = (version: number) =>
    migrateUpTo(own.url, loadConfig({}).migrationsDir, version, path.join(root, String(n++)));
  return {
    url: own.url,
    root,
    /** Applies the migrations up to and including this one. */
    to,
    /** Starts over: a new database as `version` left it (or empty), and a connection to it. */
    async at(version?: number, max = 2) {
      await db?.close();
      await own.create();
      if (version !== undefined) await to(version);
      return (db = connect(own.url, { max }));
    },
    async close() {
      await db?.close();
      await own.drop();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
