import type { Disk } from './disk';

/**
 * A small file that nothing can break: it is never written again. Each time there is a new one with the next
 * number, `places.7.json`, which is read back before older ones go. So a write that fails, or that is cut off,
 * never touches what was good. The highest number that is whole is the one that counts.
 *
 *   ["<checksum>",{"value":…,"unread":[5]}]
 *
 * `unread`: numbers that couldn't be read when this one was written. They stay, and are looked at again.
 */
export class SmallFile<T> {
  /** The newest one that is surely whole. */
  private good = -Infinity;
  /** The last one written here. */
  private last = -Infinity;
  /** Read, broken, or known to say nothing new. */
  private readonly seen = new Set<number>();
  /** There, but the phone can't read them now. That says nothing about what is in them. */
  private readonly waiting = new Set<number>();
  private listed = false;
  /** Which numbers there are, by the last listing and what was done here since. */
  private there = new Set<number>();
  private readonly folder: string;
  private readonly name: string;

  /** `old`: files from before the numbers, the newest first. */
  constructor(
    private readonly disk: Disk,
    private readonly path: string,
    private readonly old: string[] = [],
  ) {
    const at = path.lastIndexOf('/');
    this.folder = path.slice(0, Math.max(at, 0));
    this.name = path.slice(at + 1);
  }

  /** There may be more in it than was found: look again. */
  get unsure() {
    return !this.listed || this.waiting.size > 0;
  }

  /** What was found isn't the newest. */
  get stale() {
    return !this.listed || [...this.waiting].some((n) => n > this.good);
  }

  private pathOf(n: number) {
    if (n > 0) return `${this.path}.${n}.json`;
    return this.path.slice(0, this.path.length - this.name.length) + this.old[-n];
  }

  /** The newest first. */
  private numbers(): number[] {
    const found: number[] = [];
    for (const file of this.disk.list(this.folder)) {
      const n = file.startsWith(`${this.name}.`)
        ? /^(\d+)\.json$/.exec(file.slice(this.name.length + 1))?.[1]
        : undefined;
      const old = this.old.indexOf(file);
      if (n) found.push(Number(n));
      else if (old >= 0) found.push(-old);
    }
    this.there = new Set(found);
    return found.sort((a, b) => b - a);
  }

  /** What was known counts when the phone can't say it now: it has to be possible to write. */
  private known(): number[] {
    try {
      return this.numbers();
    } catch (error) {
      if (!this.listed) throw error;
      return [...this.there].sort((a, b) => b - a);
    }
  }

  /**
   * What is there and wasn't found before, the newest first. After the newest one that is whole, only what that
   * one couldn't read.
   */
  look(): T[] {
    const found: T[] = [];
    let all: number[];
    try {
      all = this.numbers();
      this.listed = true;
    } catch {
      return found;
    }
    for (const n of this.waiting) if (!all.includes(n)) this.waiting.delete(n);
    let unread: number[] | null = null;
    for (const n of all) {
      if (this.seen.has(n)) continue;
      if (unread && !unread.includes(n)) {
        this.seen.add(n);
        this.waiting.delete(n);
        continue;
      }
      let text: string | null;
      try {
        text = this.disk.read(this.pathOf(n));
      } catch {
        this.waiting.add(n);
        continue;
      }
      this.seen.add(n);
      this.waiting.delete(n);
      const got: { value: T; unread: number[] } | null =
        text === null ? null : parse<T>(text, n <= 0);
      if (!got) continue;
      found.push(got.value);
      this.good = Math.max(this.good, n);
      unread = [...(unread ?? []), ...got.unread];
    }
    return found;
  }

  /**
   * Fails when it couldn't be written. Returns whether it could be read back; if not, what was there before stays
   * as well. `alone`: whatever else is there doesn't count any more, read or not.
   */
  write(value: T, alone = false): boolean {
    let failure: unknown;
    // (Once more: a phone can be busy for a moment.)
    for (let tries = 0; tries < 2; tries++) {
      try {
        return this.writeNext(value, alone);
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }

  private writeNext(value: T, alone: boolean): boolean {
    const all = this.known();
    for (const n of all) if (!this.seen.has(n)) this.waiting.add(n);
    if (alone) this.waiting.clear();
    let n = Math.max(0, this.last, ...all) + 1;
    // (Whatever the listing said.)
    while (this.disk.size(this.pathOf(n)) !== null) n++;
    const path = this.pathOf(n);
    const text = format(value, [...this.waiting]);
    this.last = n;
    this.there.add(n);
    try {
      this.disk.write(path, text);
    } catch (error) {
      this.tryRemove(n);
      throw error;
    }
    this.seen.add(n);
    let back: string | null | undefined;
    for (let tries = 0; tries < 2 && back === undefined; tries++) {
      try {
        back = this.disk.read(path);
      } catch {
        // It can be whole all the same.
      }
    }
    if (back !== undefined && back !== text) {
      this.tryRemove(n);
      throw new Error('It wasn’t written as it is.');
    }
    const before = this.good;
    if (back === text) this.good = n;
    // The one before stays too: a battery can run out before the phone has really written the last one.
    const previous = all.find((m) => m > before && !this.waiting.has(m)) ?? before;
    const stays = (m: number) =>
      alone && back === text ? false : m === before || m === previous || this.waiting.has(m);
    for (const m of all) if (!stays(m)) this.tryRemove(m);
    return back === text;
  }

  private tryRemove(n: number) {
    try {
      this.disk.remove(this.pathOf(n));
      this.there.delete(n);
    } catch {
      // It doesn't count, and goes with a next one.
    }
  }

  /** Every one of them, the newest last. Fails when one stays. */
  remove() {
    for (const n of this.numbers().reverse()) this.disk.remove(this.pathOf(n));
  }
}

const format = (value: unknown, unread: number[]) => {
  const body = JSON.stringify({ value, unread });
  return `["${sumOf(body)}",${body}]`;
};

function parse<T>(text: string, old: boolean): { value: T; unread: number[] } | null {
  try {
    const whole = JSON.parse(text) as unknown;
    if (old) return whole && typeof whole === 'object' ? { value: whole as T, unread: [] } : null;
    const [sum, body] = whole as [string, { value: T; unread: number[] }];
    return sum === sumOf(text.slice(text.indexOf(',') + 1, -1)) && body.value ? body : null;
  } catch {
    // Half written.
    return null;
  }
}

/** Tells a file that was changed or cut off, not one that someone made to look right. (Two FNV-1a.) */
function sumOf(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b) ^ (b >>> 13);
  }
  return (
    [a, b].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('') + text.length.toString(16)
  );
}
