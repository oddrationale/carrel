/**
 * Progress rules: last writer (by client time) wins, and the "jump" hint between the reading and
 * listening places of a linked book. Places convert by chapter when the audiobook's chapters are
 * named like the ebook's documents, else by fraction of the body (ebook fraction measured in
 * characters of extracted text, audiobook fraction in time; front and back matter isn't narrated).
 */

/** epub:type values of documents that aren't part of the body. */
const SKIP_TYPES = new Set([
  'titlepage',
  'imprint',
  'colophon',
  'copyright-page',
  'endnotes',
  'footnotes',
  'rearnotes',
  'loi',
  'lot',
  'toc',
  'index',
  'landmarks',
  'page-list',
  'bibliography',
]);

export interface StoredProgress {
  editionId: string;
  locator: {
    editionId: string;
    href?: string;
    cfi?: string;
    fraction?: number;
    audioMs?: number;
    para?: number;
  };
  fraction: number;
  label: string;
  updatedAt: Date;
  device?: string | null;
}

/** True when the incoming write should replace the stored one. Ties go to the incoming write. */
export function shouldAcceptProgress(
  existing: { updatedAt: Date } | null | undefined,
  incomingAt: Date,
): boolean {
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
  /** `within`: how far into the document it names, 0..1 of that document's text, when that is known. */
  reading?: StoredProgress & { within?: number };
  listening?: StoredProgress;
  ebook?: { id: string; spine: SpineEntry[] };
  audiobook?: { id: string; durationMs: number; chapters: AudioChapter[] };
}

export interface JumpHint {
  from: 'ebook' | 'audiobook';
  to: 'ebook' | 'audiobook';
  label: string;
  locator: { editionId: string; href?: string; fraction?: number; audioMs?: number };
  /** The same place in the ebook: its document, and how far into that document's text. */
  at?: { href: string; within: number };
}

/**
 * Front and back matter no audiobook reads: Standard Ebooks names these documents after their
 * epub:type (imprint.xhtml, colophon.xhtml, uncopyright.xhtml, loi.xhtml, …); other books often
 * only have a telling label.
 */
const MATTER_FILES = new Set([
  ...SKIP_TYPES,
  'uncopyright',
  'copyright',
  'cover',
  'titlepage',
  'halftitle',
  'dedication-page',
  'license',
]);
const MATTER_LABEL =
  /^(colophon|uncopyright|copyright|imprint|title ?page|(table of )?contents|list of (illustrations|tables)|endnotes|footnotes|notes|index|bibliography|about the (author|ebook)|license)$|project gutenberg licen[cs]e/i;

export function isMatter(s: SpineEntry): boolean {
  const base = s.href
    .split('#')[0]!
    .split('/')
    .pop()!
    .replace(/\.[a-z0-9]+$/i, '')
    .toLowerCase();
  return MATTER_FILES.has(base) || MATTER_LABEL.test(s.label.trim());
}

const norm = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** A place in the ebook: spine index, and how far into that document (0..1). */
interface EbookPlace {
  index: number;
  within: number;
}

/** Characters of the spine documents before `index`. */
function charsBefore(spine: SpineEntry[], index: number) {
  let n = 0;
  for (let i = 0; i < index; i++) n += spine[i]!.chars;
  return n;
}

function fractionOf(spine: SpineEntry[], p: EbookPlace, total: number) {
  return (charsBefore(spine, p.index) + p.within * spine[p.index]!.chars) / total;
}

const sum = (numbers: number[]) => numbers.reduce((n, x) => n + x, 0);

/** How much of a document's text comes before a paragraph, 0..1. `lengths`: of its paragraphs. */
export function textBefore(lengths: number[], para: number): number {
  return sum(lengths.slice(0, para)) / (sum(lengths) || 1);
}

/** The paragraph that is `within` (0..1) into the text of its document. */
export function paragraphAt(lengths: number[], within: number): number {
  let left = within * sum(lengths);
  return Math.max(
    0,
    lengths.findIndex((n) => (left -= n) <= 0),
  );
}

/** The spine documents a narration covers: from the first to the last one that isn't front/back matter. */
function bodyRange(spine: SpineEntry[]): [number, number] {
  const body = spine.map((s, i) => (s.chars > 0 && !isMatter(s) ? i : -1)).filter((i) => i >= 0);
  if (!body.length) return [0, spine.length - 1];
  return [body[0]!, body[body.length - 1]!];
}

/** Place at a character offset, restricted to documents [from, to]. */
function placeAtChars(spine: SpineEntry[], chars: number, from: number, to: number): EbookPlace {
  let acc = charsBefore(spine, from);
  for (let i = from; i <= to; i++) {
    const c = spine[i]!.chars;
    if (c > 0 && acc + c >= chars)
      return { index: i, within: Math.min(1, Math.max(0, (chars - acc) / c)) };
    acc += c;
  }
  return { index: to, within: 1 };
}

/**
 * Where the listening place is in the ebook. When the audiobook's chapters are named like the
 * ebook's documents (narrations, and many audiobooks), go by chapter: this also works for a
 * narration of only some chapters. Otherwise by fraction of the body, so finishing the audiobook
 * lands at the end of the last chapter, never in the colophon or the license.
 */
function listeningPlace(
  spine: SpineEntry[],
  audio: NonNullable<JumpInput['audiobook']>,
  audioMs: number,
): EbookPlace | undefined {
  const [first, last] = bodyRange(spine);
  const ch = chapterAt(audio.chapters, audioMs);
  if (ch) {
    const index = spine.findIndex((s) => norm(s.label) === norm(ch.title));
    if (index >= 0) {
      const len = ch.endMs - ch.startMs;
      const within = len > 0 ? Math.min(1, Math.max(0, (audioMs - ch.startMs) / len)) : 0;
      return { index, within };
    }
  }
  if (audio.durationMs <= 0) return undefined;
  const bodyStart = charsBefore(spine, first);
  const bodyChars = charsBefore(spine, last + 1) - bodyStart;
  const f = Math.min(1, Math.max(0, audioMs / audio.durationMs));
  return placeAtChars(spine, bodyStart + f * bodyChars, first, last);
}

/** Where the reading place is: its document (by href) and how far in, else from the book fraction. */
function readingPlace(
  spine: SpineEntry[],
  reading: NonNullable<JumpInput['reading']>,
  total: number,
): EbookPlace {
  const href = reading.locator.href?.split('#')[0];
  const at = reading.fraction * total;
  const index = href ? spine.findIndex((s) => s.href.split('#')[0] === href) : -1;
  if (index < 0) return placeAtChars(spine, at, 0, spine.length - 1);
  // (At the very end the fraction is right, and says more than the first paragraph on the last page.)
  if (reading.within !== undefined && reading.fraction < 1)
    return { index, within: reading.within };
  const c = spine[index]!.chars;
  return {
    index,
    within: c > 0 ? Math.min(1, Math.max(0, (at - charsBefore(spine, index)) / c)) : 0,
  };
}

/** Audio position (and its chapter) for a reading place: by chapter name when they match, else by fraction of the body. */
function audioPlaceAt(
  spine: SpineEntry[],
  audio: NonNullable<JumpInput['audiobook']>,
  place: EbookPlace,
  total: number,
): { ms: number; chapter?: AudioChapter } | undefined {
  const named = audio.chapters.some((c) => spine.some((s) => norm(s.label) === norm(c.title)));
  if (named) {
    const label = norm(spine[place.index]!.label);
    const ch = audio.chapters.find((c) => norm(c.title) === label);
    // Reading somewhere this audiobook doesn't cover (front/back matter, or chapters not narrated).
    if (!ch) return undefined;
    // Stay inside the chapter: its end is where the next one starts.
    const ms = Math.round(ch.startMs + place.within * (ch.endMs - ch.startMs));
    return { ms: Math.max(ch.startMs, Math.min(ms, ch.endMs - 1)), chapter: ch };
  }
  const [first, last] = bodyRange(spine);
  const bodyStart = charsBefore(spine, first);
  const bodyChars = charsBefore(spine, last + 1) - bodyStart;
  const at = fractionOf(spine, place, total) * total;
  const f = bodyChars > 0 ? (at - bodyStart) / bodyChars : at / total;
  const ms = Math.round(Math.min(1, Math.max(0, f)) * audio.durationMs);
  return { ms, chapter: chapterAt(audio.chapters, ms) };
}

export function computeJump(input: JumpInput): JumpHint | undefined {
  const { reading, listening, ebook, audiobook } = input;
  if (!reading || !listening || !ebook || !audiobook) return undefined;
  const spine = ebook.spine;
  const total = spine.reduce((n, s) => n + s.chars, 0);
  if (!spine.length || total <= 0) return undefined;

  // Compare both places in ebook terms (fraction of the ebook's text).
  const audioMs =
    listening.locator.audioMs ?? Math.round(listening.fraction * audiobook.durationMs);
  const heard = listeningPlace(spine, audiobook, audioMs);
  if (!heard) return undefined;
  const read = readingPlace(spine, reading, total);
  // The reader measures its fraction its own way; keep it inside the document it names.
  const r = Math.round(fractionOf(spine, read, total) * 1e6) / 1e6;
  // (rounded: the conversions shouldn't turn 0.8 into 0.7999999999999999)
  const l = Math.round(fractionOf(spine, heard, total) * 1e6) / 1e6;

  if (l - r > JUMP_MIN_LEAD) {
    // listened further: offer a jump in the ebook
    const at = spine[heard.index]!;
    const locator: JumpHint['locator'] = { editionId: ebook.id, fraction: l };
    // An href opens at the start of that document: only use it when it's past the reading place.
    if (heard.index > read.index) locator.href = at.href;
    return {
      from: 'audiobook',
      to: 'ebook',
      label: at.label,
      locator,
      at: { href: at.href, within: heard.within },
    };
  }
  if (r - l > JUMP_MIN_LEAD && audiobook.durationMs > 0) {
    const target = audioPlaceAt(spine, audiobook, read, total);
    if (!target || target.ms <= audioMs) return undefined;
    return {
      from: 'ebook',
      to: 'audiobook',
      label: target.chapter?.title ?? formatClock(target.ms),
      locator: { editionId: audiobook.id, fraction: reading.fraction, audioMs: target.ms },
    };
  }
  return undefined;
}
