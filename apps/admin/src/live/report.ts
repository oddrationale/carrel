/** What check:live prints, for people and for `release:live`, and what it keeps of a look that failed. */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type Mark = 'pass' | 'FAIL' | 'skip';

export const line = (mark: Mark, name: string, detail: string) =>
  `${mark}  ${name}${detail ? `: ${detail}` : ''}`;

export const KEPT = 'Kept: ';

/** From everything it printed: the checks that failed, and where the screenshots are. */
export const whatFailed = (text: string) =>
  text
    .split('\n')
    .filter((l) => l.startsWith('FAIL  ') || l.startsWith(KEPT))
    .map((l) => l.replace(/^FAIL {2}/, ''));

/**
 * Moves the screenshots of a failed look away from where the next one puts its own, together with everything it
 * said. Returns the folder.
 */
export function keep(shots: string, said: string[], now = new Date()): string {
  const time = now.toISOString().slice(0, 19).replaceAll(':', '-');
  const folder = join(dirname(shots), 'live-check-failed', time);
  mkdirSync(dirname(folder), { recursive: true, mode: 0o700 });
  renameSync(shots, folder);
  writeFileSync(join(folder, 'report.txt'), `${said.join('\n')}\n`, { mode: 0o600 });
  return folder;
}
