/**
 * The smallest size of a cover, for lists on a phone. It's made when someone first asks for it, so an update of the
 * server doesn't go through the whole library. It lies next to the cover in the book's folder and goes where that goes,
 * also when the book is deleted. No row names it: without it, it's made again.
 */
import { randomUUID } from 'node:crypto';
import { rename, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { resizeToWebp } from '../worker/media-tools.js';

export const SMALLEST_COVER = 'cover-xs.webp';
const WIDTH = 240;

/** Those being made, by path: a phone can ask for one twice. */
const making = new Map<string, Promise<string>>();

const changedAt = (file: string) =>
  stat(file).then(
    (s) => s.mtime,
    () => null,
  );

/** The smallest size of this cover, or the cover itself when it can't be made. */
export async function smallestCover(cover: string): Promise<string> {
  const small = path.join(path.dirname(cover), SMALLEST_COVER);
  const of = await changedAt(cover);
  if (!of) return cover;
  // (It has the time of the cover it was made from: a new cover has the same name as the old one.)
  if ((await changedAt(small))?.getTime() === of.getTime()) return small;
  const key = `${small} ${of.getTime()}`;
  const now = making.get(key) ?? make(cover, small, of).finally(() => making.delete(key));
  making.set(key, now);
  return now;
}

async function make(cover: string, small: string, of: Date): Promise<string> {
  const part = `${small}.${randomUUID()}.part`;
  try {
    if (!(await resizeToWebp(cover, part, WIDTH))) return cover;
    await utimes(part, of, of);
    await rename(part, small);
    return small;
  } catch {
    return cover;
  } finally {
    await rm(part, { force: true }).catch(() => {});
  }
}
