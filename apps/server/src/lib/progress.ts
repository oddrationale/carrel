/**
 * Progress rules: last writer (by client time) wins, and the "jump" hint between the reading and
 * listening places of a linked book. Without an alignment, conversion is by fraction of the edition
 * (ebook fraction measured in characters of extracted text, audiobook fraction in time).
 */

export interface StoredProgress {
  editionId: string;
  locator: { editionId: string; href?: string; cfi?: string; fraction?: number; audioMs?: number; para?: number };
  fraction: number;
  label: string;
  updatedAt: Date;
  device?: string | null;
}

/** True when the incoming write should replace the stored one. Ties go to the incoming write. */
export function shouldAcceptProgress(existing: { updatedAt: Date } | null | undefined, incomingAt: Date): boolean {
  if (!existing) return true;
  return incomingAt.getTime() >= existing.updatedAt.getTime();
}

export interface SpineEntry {
  href: string;
  chars: number;
  label: string;
}

export interface AudioChapter {
  index: number;
  title: string;
  startMs: number;
  endMs: number;
}

export function spineAtFraction(spine: SpineEntry[], fraction: number): { href: string; label: string } | undefined {
  const total = spine.reduce((n, s) => n + s.chars, 0);
  if (!spine.length || total <= 0) return undefined;
  const target = Math.min(Math.max(fraction, 0), 1) * total;
  let acc = 0;
  for (const s of spine) {
    acc += s.chars;
    if (acc >= target && s.chars > 0) return { href: s.href, label: s.label };
  }
  const last = spine[spine.length - 1]!;
  return { href: last.href, label: last.label };
}

export function chapterAt(chapters: AudioChapter[], ms: number): AudioChapter | undefined {
  let found: AudioChapter | undefined;
  for (const c of chapters) {
    if (c.startMs <= ms) found = c;
    else break;
  }
  return found ?? chapters[0];
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Minimum lead (as a fraction of the book) before we offer a jump. */
export const JUMP_MIN_LEAD = 0.01;

export interface JumpInput {
  reading?: StoredProgress;
  listening?: StoredProgress;
  ebook?: { id: string; spine: SpineEntry[] };
  audiobook?: { id: string; durationMs: number; chapters: AudioChapter[] };
}

export interface JumpHint {
  from: 'ebook' | 'audiobook';
  to: 'ebook' | 'audiobook';
  label: string;
  locator: { editionId: string; href?: string; fraction?: number; audioMs?: number };
}

export function computeJump(input: JumpInput): JumpHint | undefined {
  const { reading, listening, ebook, audiobook } = input;
  if (!reading || !listening || !ebook || !audiobook) return undefined;
  const r = reading.fraction;
  const l = listening.fraction;
  if (l - r > JUMP_MIN_LEAD) {
    // listened further: offer a jump in the ebook
    const at = spineAtFraction(ebook.spine, l);
    return {
      from: 'audiobook',
      to: 'ebook',
      label: at?.label ?? `${Math.round(l * 100)}% of book`,
      locator: { editionId: ebook.id, fraction: l, ...(at ? { href: at.href } : {}) },
    };
  }
  if (r - l > JUMP_MIN_LEAD && audiobook.durationMs > 0) {
    const audioMs = Math.round(r * audiobook.durationMs);
    const ch = chapterAt(audiobook.chapters, audioMs);
    return {
      from: 'ebook',
      to: 'audiobook',
      label: ch?.title ?? formatClock(audioMs),
      locator: { editionId: audiobook.id, fraction: r, audioMs },
    };
  }
  return undefined;
}
