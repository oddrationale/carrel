/**
 * Pure helpers for narration: what to read (script), how to cut it into provider requests (chunks),
 * and how to turn provider timings back into read-along spans on the ebook's paragraphs.
 *
 * Offsets: `text` is the paragraph exactly as stored in text_segments (what the reader shows);
 * `speak` is what the voice reads (footnote markers removed, "IV" headings read as "Chapter 4.").
 * Span offsets always refer to `text`.
 */

// ---------------------------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------------------------

/** Ceiling = estimate + 10%, rounded up to whole dollars (at least $1). About $58 → up to $64. */
export function ceilingFor(costUsd: number): number {
  const raw = Math.round(costUsd * 1.1 * 1e6) / 1e6; // keep 10 × 1.1 = 11, not 11.000000000000002
  return Math.max(1, Math.ceil(raw));
}

export const roundUsd = (n: number) => Math.round(n * 1e6) / 1e6;

// ---------------------------------------------------------------------------------------------
// Script
// ---------------------------------------------------------------------------------------------

/** epub:type values (on <body> or a top-level <section>) whose documents are not read aloud. */
export const SKIP_TYPES = new Set([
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

export interface DocStructure {
  /** epub:type tokens on the document's body and top-level sections */
  types: string[];
  /** paragraph index → [start, end) ranges (in `text` offsets) of footnote markers to leave unread */
  noterefs: Map<number, [number, number][]>;
  /** paragraph indexes that are headings (h1–h6, hgroup) */
  headingParas: Set<number>;
  /** paragraphs not read aloud (footnotes, Project Gutenberg boilerplate) */
  skipParas: Set<number>;
}

export function shouldSkipDoc(d: DocStructure | undefined): boolean {
  if (!d) return false;
  return d.types.some((t) => SKIP_TYPES.has(t));
}

export interface ScriptPara {
  href: string;
  para: number;
  text: string;
  speak: string;
  /** speak offset → text offset (length speak.length + 1); omitted when speak === text */
  map?: number[];
}

export interface ScriptChapter {
  title: string;
  spineIndex: number;
  paras: ScriptPara[];
}

export interface Script {
  chapters: ScriptChapter[];
  /** characters the voice will read (what is billed) */
  characters: number;
  /** characters of every narratable paragraph in the ebook (for read-along coverage) */
  bookCharacters: number;
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };

export function romanToInt(s: string): number | null {
  if (!/^[IVXLC]+$/.test(s)) return null;
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN[s[i]!]!;
    const next = ROMAN[s[i + 1] ?? ''] ?? 0;
    total += v < next ? -v : v;
  }
  return total > 0 && total < 200 ? total : null;
}

/** "IV" → "Chapter 4.", "CHAPTER IV. The Sea" → "Chapter 4. The Sea."; null when nothing to rewrite. */
export function rewriteHeading(s: string): string | null {
  const bare = romanToInt(s.replace(/[.\s]+$/, ''));
  if (bare !== null) return `Chapter ${bare}.`;
  const m = /^(chapter|book|part|section|volume)\s+([IVXLC]+)\b\.?\s*(.*)$/i.exec(s);
  if (!m) return null;
  const n = romanToInt(m[2]!.toUpperCase());
  if (n === null) return null;
  const word = m[1]![0]!.toUpperCase() + m[1]!.slice(1).toLowerCase();
  const rest = m[3]!.trim();
  return rest ? `${word} ${n}. ${/[.!?]$/.test(rest) ? rest : `${rest}.`}` : `${word} ${n}.`;
}

/** Remove ranges from text; returns what to speak and the speak→text offset map. */
export function speakable(
  text: string,
  remove: [number, number][] = [],
): { speak: string; map?: number[] } {
  if (!remove.length) return { speak: text };
  const sorted = [...remove].sort((a, b) => a[0] - b[0]);
  let speak = '';
  const map: number[] = [];
  let r = 0;
  for (let i = 0; i < text.length; i++) {
    while (r < sorted.length && sorted[r]![1] <= i) r++;
    const inRange = r < sorted.length && sorted[r]![0] <= i && i < sorted[r]![1];
    if (inRange) continue;
    map.push(i);
    speak += text[i];
  }
  map.push(text.length);
  // collapse spaces left behind ("bank. 1 She" → "bank. She")
  let out = '';
  const outMap: number[] = [];
  for (let i = 0; i < speak.length; i++) {
    if (speak[i] === ' ' && (out.endsWith(' ') || out.length === 0)) continue;
    out += speak[i];
    outMap.push(map[i]!);
  }
  while (out.endsWith(' ')) {
    out = out.slice(0, -1);
    outMap.pop();
  }
  outMap.push(text.length);
  return { speak: out, map: outMap };
}

const HAS_WORD = /[\p{L}\p{N}]/u;

export interface SegmentLike {
  spineIndex: number;
  spineHref: string;
  para: number;
  chapterLabel: string;
  text: string;
}

/**
 * Build the narration script from text segments (book order). Front and back matter is skipped by
 * epub:type; footnote markers are left unread; a bare roman-numeral heading is read as "Chapter N.".
 * Chapters are runs of paragraphs with the same chapter label in the same spine document.
 */
export function buildScript(
  segments: SegmentLike[],
  structure: Map<string, DocStructure>,
  opts: { chapterRange?: { from: number; to: number } } = {},
): Script {
  const chapters: ScriptChapter[] = [];
  let bookCharacters = 0;
  let cur: ScriptChapter | null = null;
  for (const seg of segments) {
    const doc = structure.get(seg.spineHref);
    if (shouldSkipDoc(doc)) continue;
    if (!HAS_WORD.test(seg.text)) continue;
    if (doc?.skipParas.has(seg.para)) continue;
    const isHeading = doc?.headingParas.has(seg.para) ?? false;
    let { speak, map } = speakable(seg.text, doc?.noterefs.get(seg.para) ?? []);
    if (!HAS_WORD.test(speak)) continue;
    if (!cur || cur.spineIndex !== seg.spineIndex || cur.title !== seg.chapterLabel) {
      cur = { title: seg.chapterLabel, spineIndex: seg.spineIndex, paras: [] };
      chapters.push(cur);
    }
    const firstBareNumeral =
      cur.paras.length === 0 && romanToInt(speak.replace(/[.\s]+$/, '')) !== null;
    const rewritten = isHeading || firstBareNumeral ? rewriteHeading(speak) : null;
    if (rewritten !== null) {
      speak = rewritten;
      // every spoken character points into the whole heading
      map = Array.from({ length: speak.length + 1 }, (_, i) =>
        i === speak.length ? seg.text.length : 0,
      );
    } else if (!/[.!?…:;,”’"')\]]$/.test(speak) && isHeading) {
      speak = `${speak}.`; // a pause after headings
      if (map) map.splice(map.length - 1, 0, seg.text.length);
      else
        map = [
          ...Array.from({ length: seg.text.length }, (_, i) => i),
          seg.text.length,
          seg.text.length,
        ];
    }
    const p: ScriptPara = { href: seg.spineHref, para: seg.para, text: seg.text, speak };
    if (map) p.map = map;
    cur.paras.push(p);
    bookCharacters += seg.text.length;
  }
  let picked = chapters;
  if (opts.chapterRange) picked = chapters.slice(opts.chapterRange.from, opts.chapterRange.to + 1);
  const characters = picked.reduce(
    (n, c) => n + c.paras.reduce((m, p) => m + p.speak.length, 0),
    0,
  );
  return { chapters: picked, characters, bookCharacters };
}

export const toText = (p: ScriptPara, speakOffset: number): number =>
  p.map
    ? p.map[Math.max(0, Math.min(speakOffset, p.map.length - 1))]!
    : Math.max(0, Math.min(speakOffset, p.text.length));

// ---------------------------------------------------------------------------------------------
// Chunking
// ---------------------------------------------------------------------------------------------

export interface ChunkPiece {
  /** index into chapter.paras */
  pi: number;
  /** [from, to) in the paragraph's speak text */
  from: number;
  to: number;
}

export interface Chunk {
  pieces: ChunkPiece[];
  /** what is sent to the provider */
  text: string;
  /** offset of each piece in `text` */
  offsets: number[];
}

/** Sentence boundaries in a string: offsets just after each sentence end (excluding the last). */
export function sentenceBreaks(s: string): number[] {
  const out: number[] = [];
  // (a footnote number may follow the full stop: "bank.1 Then")
  const re = /[.!?…]+[”’"')\]]*\d{0,3}\s+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const end = m.index + m[0].length;
    if (end < s.length) out.push(end);
  }
  return out;
}

/** Split [0, s.length) into pieces no longer than max, at sentence ends (then spaces, then hard). */
export function splitLong(s: string, max: number): [number, number][] {
  const out: [number, number][] = [];
  let start = 0;
  const breaks = sentenceBreaks(s);
  while (s.length - start > max) {
    const limit = start + max;
    let cut = 0;
    for (const b of breaks) if (b > start && b <= limit) cut = b;
    if (!cut) {
      const sp = s.lastIndexOf(' ', limit);
      cut = sp > start ? sp + 1 : limit;
    }
    out.push([start, cut]);
    start = cut;
  }
  out.push([start, s.length]);
  return out
    .map(([a, b]) => {
      // trim spaces at piece edges
      while (a < b && s[a] === ' ') a++;
      while (b > a && s[b - 1] === ' ') b--;
      return [a, b] as [number, number];
    })
    .filter(([a, b]) => b > a);
}

/**
 * Cut a chapter into provider requests.
 * - `phrase` (ElevenLabs): pack whole paragraphs, joined by blank lines, up to maxChars per request.
 * - `paragraph` (Microsoft): one paragraph per request (long ones split at sentences).
 * Paragraphs longer than maxChars are split at sentence ends.
 */
export function chunkChapter(
  ch: ScriptChapter,
  maxChars: number,
  mode: 'phrase' | 'paragraph',
): Chunk[] {
  const pieces: (ChunkPiece & { len: number })[] = [];
  ch.paras.forEach((p, pi) => {
    for (const [from, to] of splitLong(p.speak, maxChars))
      pieces.push({ pi, from, to, len: to - from });
  });
  const chunks: Chunk[] = [];
  let cur: Chunk | null = null;
  const sep = (prev: ChunkPiece, next: ChunkPiece) => (prev.pi === next.pi ? ' ' : '\n\n');
  for (const pc of pieces) {
    const piece: ChunkPiece = { pi: pc.pi, from: pc.from, to: pc.to };
    const t = ch.paras[pc.pi]!.speak.slice(pc.from, pc.to);
    if (mode === 'phrase' && cur) {
      const last = cur.pieces[cur.pieces.length - 1]!;
      const s = sep(last, piece);
      if (cur.text.length + s.length + t.length <= maxChars) {
        cur.offsets.push(cur.text.length + s.length);
        cur.text += s + t;
        cur.pieces.push(piece);
        continue;
      }
    }
    cur = { pieces: [piece], text: t, offsets: [0] };
    chunks.push(cur);
  }
  return chunks;
}

// ---------------------------------------------------------------------------------------------
// Phrases and spans
// ---------------------------------------------------------------------------------------------

export interface WordTiming {
  text: string;
  /** seconds */
  start: number;
  end: number;
}

/**
 * Find each provider word in the request text, in order. Words are whitespace-split by the provider,
 * so a sequential search normally matches exactly; anything unmatched takes the next token.
 * Returns [start, end) offsets in `text`.
 */
export function locateWords(text: string, words: WordTiming[]): [number, number][] {
  const out: [number, number][] = [];
  let cur = 0;
  for (const w of words) {
    while (cur < text.length && /\s/.test(text[cur]!)) cur++;
    const token = w.text.trim();
    if (!token) {
      out.push([cur, cur]);
      continue;
    }
    if (text.startsWith(token, cur)) {
      out.push([cur, cur + token.length]);
      cur += token.length;
      continue;
    }
    const found = text.indexOf(token, cur);
    if (found >= 0 && found - cur < 80) {
      out.push([found, found + token.length]);
      cur = found + token.length;
      continue;
    }
    // fall back: the next whitespace-delimited token
    let end = cur;
    while (end < text.length && !/\s/.test(text[end]!)) end++;
    out.push([cur, Math.max(cur, end)]);
    cur = end;
  }
  return out;
}

const CLAUSE_BREAK = /[,;:—–]+[”’"')\]]*\s*/g;
const wordCount = (s: string) => (s.match(/\S+/g) ?? []).length;

/**
 * Phrase ranges of a paragraph's text: sentences, and sentences longer than `maxWords` words are
 * split at commas, semicolons, colons and dashes (pieces shorter than 3 words are merged back).
 */
export function phraseRanges(text: string, maxWords = 12): [number, number][] {
  const sentences: [number, number][] = [];
  let start = 0;
  for (const b of sentenceBreaks(text)) {
    sentences.push([start, b]);
    start = b;
  }
  sentences.push([start, text.length]);
  const out: [number, number][] = [];
  for (const [a, b] of sentences) {
    const s = text.slice(a, b);
    if (wordCount(s) <= maxWords) {
      out.push([a, b]);
      continue;
    }
    const cuts: number[] = [];
    let m: RegExpExecArray | null;
    CLAUSE_BREAK.lastIndex = 0;
    while ((m = CLAUSE_BREAK.exec(s))) {
      const end = m.index + m[0].length;
      if (end < s.length) cuts.push(end);
    }
    let from = 0;
    const pieces: [number, number][] = [];
    for (const c of cuts) {
      pieces.push([from, c]);
      from = c;
    }
    pieces.push([from, s.length]);
    // merge short pieces into the previous one (or the next, for the first)
    const merged: [number, number][] = [];
    for (const p of pieces) {
      const last = merged[merged.length - 1];
      if (last && (wordCount(s.slice(p[0], p[1])) < 3 || wordCount(s.slice(last[0], last[1])) < 3))
        last[1] = p[1];
      else merged.push([p[0], p[1]]);
    }
    for (const [x, y] of merged) out.push([a + x, a + y]);
  }
  return out
    .map(([x, y]) => {
      while (y > x && /\s/.test(text[y - 1]!)) y--;
      return [x, y] as [number, number];
    })
    .filter(([x, y]) => y > x);
}

export interface Span {
  href: string;
  para: number;
  start?: number;
  end?: number;
  startMs: number;
  endMs: number;
}

/**
 * Phrase spans for one ElevenLabs request: map each timed word to its paragraph and text offset,
 * then group words by phrase. Times are relative to the start of this request's audio.
 */
export function phraseSpansForChunk(
  ch: ScriptChapter,
  chunk: Chunk,
  words: WordTiming[],
  clipMs: number,
  maxWords = 12,
): Span[] {
  const located = locateWords(chunk.text, words);
  // which piece each word starts in
  const pieceAt = (off: number) => {
    let k = 0;
    for (let i = 0; i < chunk.offsets.length; i++) if (chunk.offsets[i]! <= off) k = i;
    return k;
  };
  const byPara = new Map<number, { textOff: number; startMs: number; endMs: number }[]>();
  located.forEach(([s], i) => {
    const w = words[i]!;
    const k = pieceAt(s);
    const piece = chunk.pieces[k]!;
    const p = ch.paras[piece.pi]!;
    const speakOff = piece.from + (s - chunk.offsets[k]!);
    const startMs = Math.max(0, Math.min(clipMs, Math.round(w.start * 1000)));
    const endMs = Math.max(startMs, Math.min(clipMs, Math.round(w.end * 1000)));
    const list = byPara.get(piece.pi) ?? [];
    list.push({ textOff: toText(p, speakOff), startMs, endMs });
    byPara.set(piece.pi, list);
  });
  const spans: Span[] = [];
  const seenParas = [...new Set(chunk.pieces.map((p) => p.pi))];
  for (const pi of seenParas) {
    const p = ch.paras[pi]!;
    const ws = byPara.get(pi) ?? [];
    if (!ws.length) continue;
    // only the part of the paragraph this chunk reads
    const pcs = chunk.pieces.filter((x) => x.pi === pi);
    const lo = toText(p, pcs[0]!.from);
    const hi = toText(p, pcs[pcs.length - 1]!.to);
    const ranges = phraseRanges(p.text, maxWords).filter(([a, b]) => b > lo && a < hi);
    for (const [a, b] of ranges) {
      const inside = ws.filter((w) => w.textOff >= a && w.textOff < b);
      if (!inside.length) continue;
      spans.push({
        href: p.href,
        para: p.para,
        start: Math.max(a, lo),
        end: Math.min(b, Math.max(hi, lo)),
        startMs: Math.min(...inside.map((w) => w.startMs)),
        endMs: Math.max(...inside.map((w) => w.endMs)),
      });
    }
    // a heading read as "Chapter 4." maps every word to offset 0: one span for the whole paragraph
    if (!spans.some((s) => s.para === p.para && s.href === p.href)) {
      spans.push({
        href: p.href,
        para: p.para,
        start: 0,
        end: p.text.length,
        startMs: Math.min(...ws.map((w) => w.startMs)),
        endMs: Math.max(...ws.map((w) => w.endMs)),
      });
    }
  }
  return spans.sort((x, y) => x.startMs - y.startMs);
}

/** Paragraph span for one Microsoft request (one paragraph, or part of a long one). */
export function paragraphSpanForChunk(ch: ScriptChapter, chunk: Chunk, clipMs: number): Span[] {
  const p = ch.paras[chunk.pieces[0]!.pi]!;
  return [{ href: p.href, para: p.para, startMs: 0, endMs: clipMs }];
}

export interface ClipSpans {
  durationMs: number;
  spans: Span[];
}

/**
 * Lay clips out on the chapter's timeline (each followed by `gapMs` of silence) and return
 * chapter-relative spans: sorted, monotonic, parts of one paragraph merged (paragraph mode), and
 * each span stretched to the next one's start so the highlight doesn't flicker in pauses.
 */
export function chapterSpans(
  clips: ClipSpans[],
  gapMs: number,
  granularity: 'phrase' | 'paragraph',
): { spans: Span[]; durationMs: number } {
  const spans: Span[] = [];
  let t = 0;
  for (const c of clips) {
    for (const s of c.spans) spans.push({ ...s, startMs: s.startMs + t, endMs: s.endMs + t });
    t += c.durationMs + gapMs;
  }
  spans.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const out: Span[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (granularity === 'paragraph' && last && last.href === s.href && last.para === s.para) {
      last.endMs = Math.max(last.endMs, s.endMs);
      continue;
    }
    if (last && s.startMs < last.endMs) {
      // overlapping word timings: keep times monotonic
      last.endMs = Math.max(last.startMs, s.startMs);
    }
    out.push({ ...s });
  }
  for (let i = 0; i + 1 < out.length; i++) {
    const a = out[i]!;
    const b = out[i + 1]!;
    if (b.startMs > a.endMs && b.startMs - a.endMs <= 3000) a.endMs = b.startMs;
  }
  return { spans: out, durationMs: Math.max(0, t) };
}
