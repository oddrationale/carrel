import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vite-plus/test';

const script = join(import.meta.dirname, '../../mobile/scripts/gradle.sh');
let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Runs it with a Gradle that fails with these messages, one after the other, and then passes. */
function gradle(...failures: string[]) {
  dir = mkdtempSync(join(tmpdir(), 'carrel-gradle-'));
  failures.forEach((text, i) => writeFileSync(join(dir, `${i + 1}`), text));
  const file = join(dir, 'gradlew');
  writeFileSync(
    file,
    '#!/bin/sh\necho "$*" >> tries\nn=$(wc -l < tries)\n[ -f $((n)) ] || exit 0\ncat $((n)) >&2; exit 7\n',
  );
  chmodSync(file, 0o755);
  const { status } = spawnSync(script, [':app:assembleRelease', '-Dx=a b'], {
    cwd: dir,
    env: { ...process.env, GRADLE_RETRY_SECONDS: '0 0 0 0' },
  });
  return { status, tries: readFileSync(join(dir, 'tries'), 'utf8').trim().split('\n') };
}

// The first is what the APK of 0.5.1 failed with.
const DOWNLOADS = [
  "Plugin [id: 'org.gradle.toolchains.foojay-resolver-convention', version: '1.0.0'] was not found in any of the following sources:",
  "> Could not GET 'https://repo.maven.apache.org/maven2/x.pom'. Received status code 502",
];

it('tries the APK build again when a download failed', () => {
  expect(gradle(...DOWNLOADS)).toEqual({
    status: 0,
    tries: Array(3).fill(':app:assembleRelease -Dx=a b'),
  });
});
it('gives up after the fifth time', () => {
  const five = [...DOWNLOADS, ...DOWNLOADS, ...DOWNLOADS].slice(0, 5);
  expect(gradle(...five)).toMatchObject({ status: 7, tries: { length: 5 } });
});
it('doesn’t try anything else again', () => {
  expect(gradle('error: cannot find symbol')).toMatchObject({ status: 7, tries: { length: 1 } });
  expect(gradle()).toMatchObject({ status: 0, tries: { length: 1 } });
});
