import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { clip, LONGEST } from '../lib/normalize.js';

const exec = promisify(execFile);

export interface ProbeResult {
  durationMs: number;
  tags: Record<string, string>;
  chapters: { startMs: number; endMs: number; title?: string }[];
  hasCover: boolean;
  codec?: string;
}

/** Tags that hold more than a title: what the book is about, and lists of people. */
const LONG_TAGS = /^(description|synopsis|comment|lyrics)/;
const PEOPLE_TAGS = /^(artist|album_artist|author|composer|narrator|performer)$/;

/** A file's tags or a chapter's, by their names in small letters, none longer than the library keeps. */
function lowerTags(t: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(t ?? {}))
    if (typeof v === 'string' && v.trim()) {
      const name = k.toLowerCase();
      const max = LONG_TAGS.test(name)
        ? LONGEST.description
        : PEOPLE_TAGS.test(name)
          ? LONGEST.people
          : LONGEST.title;
      out[name] = clip(v.trim(), max);
    }
  return out;
}

export async function ffprobe(file: string): Promise<ProbeResult> {
  const { stdout } = await exec(
    process.env.FFPROBE_PATH ?? 'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      '-show_chapters',
      file,
    ],
    { maxBuffer: 32 * 1024 * 1024, timeout: 120_000 },
  );
  const j = JSON.parse(stdout) as {
    format?: { duration?: string; tags?: Record<string, unknown> };
    streams?: {
      codec_type?: string;
      codec_name?: string;
      duration?: string;
      disposition?: { attached_pic?: number };
      tags?: Record<string, unknown>;
    }[];
    chapters?: { start_time?: string; end_time?: string; tags?: Record<string, unknown> }[];
  };
  const audio = j.streams?.find((s) => s.codec_type === 'audio');
  const dur = Number(j.format?.duration ?? audio?.duration ?? 0);
  const tags = { ...lowerTags(audio?.tags), ...lowerTags(j.format?.tags) };
  const res: ProbeResult = {
    durationMs: Number.isFinite(dur) ? Math.round(dur * 1000) : 0,
    tags,
    chapters: (j.chapters ?? []).map((c) => {
      const t = lowerTags(c.tags);
      const ch: { startMs: number; endMs: number; title?: string } = {
        startMs: Math.round(Number(c.start_time ?? 0) * 1000),
        endMs: Math.round(Number(c.end_time ?? 0) * 1000),
      };
      if (t.title) ch.title = t.title;
      return ch;
    }),
    hasCover: !!j.streams?.some(
      (s) =>
        s.codec_type === 'video' &&
        (s.disposition?.attached_pic === 1 || s.codec_name === 'mjpeg' || s.codec_name === 'png'),
    ),
  };
  if (audio?.codec_name) res.codec = audio.codec_name;
  return res;
}

/** Extract an embedded cover (attached picture) as JPEG. */
export async function extractCover(file: string, outJpg: string): Promise<boolean> {
  try {
    await exec(
      process.env.FFMPEG_PATH ?? 'ffmpeg',
      ['-y', '-v', 'error', '-i', file, '-map', '0:v:0', '-frames:v', '1', '-q:v', '3', outJpg],
      {
        timeout: 60_000,
      },
    );
    return true;
  } catch {
    return false;
  }
}

/** An image's width / height, or null when it can't be read. */
export async function imageAspect(file: string): Promise<number | null> {
  try {
    const { stdout } = await exec(
      process.env.FFPROBE_PATH ?? 'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height'].concat([
        '-of',
        'csv=p=0',
        file,
      ]),
      { timeout: 30_000 },
    );
    const [w, h] = stdout.trim().split(',').map(Number);
    return w && h ? Math.round((w / h) * 1000) / 1000 : null;
  } catch {
    return null;
  }
}

/** Resize an image to a JPEG of the given width (keeps aspect). */
export async function resizeImage(input: string, outJpg: string, width: number): Promise<boolean> {
  try {
    await exec(
      process.env.FFMPEG_PATH ?? 'ffmpeg',
      [
        '-y',
        '-v',
        'error',
        '-i',
        input,
        '-vf',
        `scale='min(${width},iw)':-2`,
        '-frames:v',
        '1',
        '-q:v',
        '3',
        outJpg,
      ],
      { timeout: 60_000 },
    );
    return true;
  } catch {
    return false;
  }
}
