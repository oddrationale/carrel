import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { startPostgres } from './postgres.js';

const dir = mkdtempSync(path.join(tmpdir(), 'carrel-fake-runtime-'));
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test('a throwaway Postgres that fails to start takes its volume with it', async () => {
  // Stands in for docker: it writes down what it is asked, and can't say which port it gave.
  const bin = path.join(dir, 'runtime');
  const log = path.join(dir, 'log');
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> '${log}'\n[ "$1" != port ]\n`);
  chmodSync(bin, 0o755);
  vi.stubEnv('CONTAINER_RUNTIME', bin);

  await expect(startPostgres('carrel-fake')).rejects.toThrow();
  expect(readFileSync(log, 'utf8').trim().split('\n').at(-1)).toBe('rm -f -v carrel-fake');
});
