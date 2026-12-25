/** What tells one file, or one edition, from another: its SHA-256. */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

/** An edition's content hash: the file's own hash, or a hash of its files' hashes. */
export const contentHashOf = (shas: string[]) =>
  shas.length === 1 ? shas[0]! : createHash('sha256').update(shas.join('\n')).digest('hex');
