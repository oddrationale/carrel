/** Throwaway containers leave nothing behind: a stand-in for docker writes down how they are removed. */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { compareBackups } from '../src/release/compare.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
let dir: string;
let bin: string;
const asked = () => readFileSync(path.join(dir, 'log'), 'utf8').split('\n');

/** It fails at `fails`, a command of docker's, and does nothing at the others. */
function runtime(fails: string) {
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> '${dir}/log'\n[ "$1" != ${fails} ]\n`);
  chmodSync(bin, 0o755);
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'carrel-fake-runtime-'));
  bin = path.join(dir, 'runtime');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test.each(['run', 'exec'])('comparing backups removes the volume too, when %s fails', (command) => {
  runtime(command);
  mkdirSync(path.join(dir, 'scripts/dev'), { recursive: true });
  writeFileSync(path.join(dir, 'scripts/dev/container.sh'), `#!/bin/sh\necho '${bin}'\n`);
  chmodSync(path.join(dir, 'scripts/dev/container.sh'), 0o755);

  expect(() => compareBackups('before', 'after', dir)).toThrow();
  expect(asked()).toContain(`rm -f -v carrel-compare-${process.pid}`);
});

test('trying an image removes the volumes of its containers', () => {
  runtime('network');
  const run = spawnSync('bash', [path.join(ROOT, 'scripts/ci/try-image.sh'), 'some-image'], {
    env: { ...process.env, CONTAINER_RUNTIME: bin },
  });
  expect(run.status).not.toBe(0);
  expect(asked().find((l) => l.startsWith('rm '))).toMatch(/^rm -f -v .*-db$/);
});
