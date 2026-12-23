/** The scheduled scan of the source folders: once a night, unless somebody chose otherwise. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PgBoss } from 'pg-boss';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, inject, it } from 'vite-plus/test';
import { loadConfig } from '../src/config.js';
import { scheduleScans } from '../src/worker/index.js';

const DB = 'carrel_scan_schedule_test';
const repo = path.resolve(import.meta.dirname, '../../..');

let admin: postgres.Sql;
let boss: PgBoss;

beforeAll(async () => {
  const dbUrl = inject('dbUrl');
  admin = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${DB} with (force)`);
  await admin.unsafe(`create database ${DB}`);
  const url = new URL(dbUrl);
  url.pathname = `/${DB}`;
  boss = new PgBoss({
    connectionString: url.toString(),
    schedule: false,
    supervise: false,
    max: 2,
  });
  await boss.start();
});

afterAll(async () => {
  await boss?.stop({ graceful: false });
  await admin?.unsafe(`drop database if exists ${DB} with (force)`);
  await admin?.end();
});

it('is at night unless SCAN_CRON says otherwise, also when compose passes nothing', () => {
  expect(loadConfig({}).scanCron).toBe('0 5 * * *');
  expect(loadConfig({ SCAN_CRON: ' ' }).scanCron).toBe('0 5 * * *');
  expect(loadConfig({ SCAN_CRON: '*/30 * * * *' }).scanCron).toBe('*/30 * * * *');
  const compose = readFileSync(path.join(repo, 'docker-compose.yml'), 'utf8');
  expect(/SCAN_CRON: '\$\{SCAN_CRON:-(.*)\}'/.exec(compose)?.[1]).toBe(loadConfig({}).scanCron);
});

it('replaces what a server has stored from before, and stays as it was set', async () => {
  // As Carrel up to 0.4.0 stored it.
  await boss.createQueue('scan-all', { retryLimit: 0 });
  await boss.schedule('scan-all', '*/30 * * * *', {});
  const stored = async () => (await boss.getSchedules()).map((s) => [s.name, s.cron, s.timezone]);

  await scheduleScans(boss, loadConfig({ TZ: 'Europe/Amsterdam' }));
  expect(await stored()).toEqual([['scan-all', '0 5 * * *', 'Europe/Amsterdam']]);

  for (let start = 0; start < 2; start++)
    await scheduleScans(boss, loadConfig({ SCAN_CRON: '15 * * * *' }));
  expect(await stored()).toEqual([['scan-all', '15 * * * *', 'UTC']]);
});
