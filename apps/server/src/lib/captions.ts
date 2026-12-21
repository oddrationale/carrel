/** Reads a transcript file: Carrel's JSON, or the SRT and WebVTT that speech tools write. */
import type { TranscriptSegment } from '@carrel/shared';

const TIME = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;

function ms(t: string): number | null {
  const m = TIME.exec(t);
  if (!m) return null;
  return (
    (Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 +
    Number(m[4]!.padEnd(3, '0'))
  );
}

/** Cues of an SRT or WebVTT file; a WebVTT voice tag (`<v Anne>`) becomes the speaker. */
export function parseCaptions(file: string): TranscriptSegment[] {
  const out: TranscriptSegment[] = [];
  for (const block of file
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)) {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const [a, b] = lines[at]!.split('-->');
    const startMs = ms(a ?? '');
    const endMs = ms(b ?? '');
    if (startMs === null || endMs === null) continue;
    const raw = lines.slice(at + 1).join(' ');
    const speaker = /<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(raw)?.[1]?.trim();
    const text = raw
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) out.push({ startMs, endMs, text, ...(speaker ? { speaker } : {}) });
  }
  return out;
}
