/**
 * Says whether an update waits for somebody anyway, for ci.yml. The commit message comes on stdin:
 *   git log -1 --format=%B <commit> | node apps/admin/src/updates/waits.ts
 */
import { readFileSync } from 'node:fs';
import { waitsAnyway } from './policy.ts';

console.log(`waits=${waitsAnyway(readFileSync(0, 'utf8'))}`);
