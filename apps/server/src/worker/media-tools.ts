import { execFile } from 'node:child_process';
import { open, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { clip, LONGEST } from '../lib/normalize.js';

const exec = promisify(execFile);

/**
 * Files come from anywhere, whatever their name says, and ffmpeg knows hundreds of formats that no audiobook
 * or cover uses. These go before `-i`, so it only opens the ones below, and nothing but the file itself.
 */
const AUDIO_FORMATS = 'mp3,mov,ogg,flac,aac';
const IMAGE_CODECS = 'mjpeg,png,webp,gif,bmp';
const AUDIO_CODECS =
  'aac,aac_latm,mp3,mp3float,mp2,mp2float,alac,flac,vorbis,libvorbis,opus,libopus,ac3,eac3,mov_text';
/** 40 megapixels: twice the largest covers in stores. A few KB can claim to be an image of any size. */
const MAX_PIXELS = '40000000';

/** Input options for an audio file: a path, or a signed address in the bucket. */
export const audioInput = (file: string): string[] => [
  '-protocol_whitelist',
  /^https?:/.test(file) ? 'http,https,tls,tcp' : 'file',
  '-format_whitelist',
  AUDIO_FORMATS,
  '-codec_whitelist',
  `${AUDIO_CODECS},${IMAGE_CODECS}`,
  '-max_pixels',
  MAX_PIXELS,
];

/** ffmpeg's format for an image, by its first bytes; null when it's none that a cover can be. */
async function imageFormat(file: string): Promise<string | null> {
  const f = await open(file);
  try {
    const { buffer } = await f.read(Buffer.alloc(12), 0, 12, 0);
    const start = buffer.toString('latin1');
    if (start.startsWith('\xff\xd8\xff')) return 'jpeg_pipe';
    if (start.startsWith('\x89PNG')) return 'png_pipe';
    if (start.startsWith('GIF8')) return 'gif';
    if (start.startsWith('RIFF') && start.endsWith('WEBP')) return 'webp_pipe';
    if (start.startsWith('BM')) return 'bmp_pipe';
    return null;
  } finally {
    await f.close();
  }
}

async function imageInput(file: string): Promise<string[]> {
  const format = await imageFormat(file);
  if (!format) throw new Error('Not an image a cover can be.');
  return [
    '-protocol_whitelist',
    'file',
    '-codec_whitelist',
    IMAGE_CODECS,
    '-max_pixels',
    MAX_PIXELS,
    '-threads',
    '1',
    '-f',
    format,
  ];
}

/** Write to this very path: a "%" in it (from a title) isn't a pattern for numbering files. */
const ONE_IMAGE = ['-update', '1'];

/** How one JPEG is written, from a filtered picture to `outJpg`. */
const jpeg = (outJpg: string) => ['-frames:v', '1', '-q:v', '3', ...ONE_IMAGE, outJpg];
const atMost = (width: number) => `scale='min(${width},iw)':-2`;

/** One image at a time: each can take a few hundred MB. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = last.then(work);
  last = turn.catch(() => {});
  return turn;
}

export interface ProbeResult {
  durationMs: number;
  tags: Record<string, string>;
  chapters: { startMs: number; endMs: number; title?: string }[];
  /** The stream that holds the cover, if there's one Carrel takes */
  cover?: number;
  codec?: string;
  /** It has no audio at all */
  noAudio?: boolean;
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

const PROBE = { maxBuffer: 32 * 1024 * 1024, timeout: 120_000 };

/**
 * The same details from ffmpeg, which goes on without the streams it may not open (a video track, or a cover
 * in an odd format). Null when that's the audio itself.
 */
async function probeAround(file: string): Promise<ProbeResult | null> {
  const args = [
    '-hide_banner',
    '-nostdin',
    ...audioInput(file),
    '-i',
    file,
    '-f',
    'ffmetadata',
    '-',
  ];
  const { stdout, stderr } = await exec(process.env.FFMPEG_PATH ?? 'ffmpeg', args, PROBE);
  const streams = [...stderr.matchAll(/^ {2}Stream #0:(\d+)\S*: (Audio|Video): (\w+)(.*)$/gm)].map(
    (m) => ({ index: Number(m[1]), type: m[2]!, codec: m[3]!, rest: m[4]! }),
  );
  const audio = streams.find((s) => s.type === 'Audio');
  if (!audio || !AUDIO_CODECS.split(',').includes(audio.codec)) return null;
  const long = /^ {2}Duration: (\d+):(\d\d):(\d\d\.\d+)/m.exec(stderr);
  const res: ProbeResult = {
    durationMs: long
      ? Math.round((Number(long[1]) * 3600 + Number(long[2]) * 60 + Number(long[3])) * 1000)
      : 0,
    tags: {},
    chapters: [],
    codec: audio.codec,
  };
  const pictures = streams.filter(
    (s) => s.type === 'Video' && IMAGE_CODECS.split(',').includes(s.codec),
  );
  const cover = pictures.find((s) => s.rest.includes('(attached pic)')) ?? pictures[0];
  if (cover) res.cover = cover.index;

  // ";FFMETADATA1": the file's tags, then sections, with a backslash before =, ;, #, \ and line ends.
  const sections: { name: string; tags: Record<string, string> }[] = [{ name: '', tags: {} }];
  for (const [line] of stdout.matchAll(/(?:\\[^]|[^\\\n])+/g)) {
    const name = /^\[(\w+)\]$/.exec(line)?.[1];
    if (name) sections.push({ name, tags: {} });
    const m = /^((?:\\[^]|[^\\=])+)=([^]*)$/.exec(line);
    const plain = (t: string) => t.replace(/\\([^])/g, '$1');
    if (!name && m) sections.at(-1)!.tags[plain(m[1]!)] = plain(m[2]!);
  }
  for (const { name, tags } of sections) {
    const t = lowerTags(tags);
    if (name === 'CHAPTER') {
      const [num, den] = (t.timebase ?? '1/1000000000').split('/').map(Number);
      const ms = (n: string | undefined) => Math.round((Number(n ?? 0) * num! * 1000) / den!);
      res.chapters.push({
        startMs: ms(t.start),
        endMs: ms(t.end),
        ...(t.title ? { title: t.title } : {}),
      });
    } else res.tags = { ...t, ...res.tags };
  }
  return res;
}

/** Read an audio file's details. Pictures and video in it that aren't of a kind above are left alone. */
export async function ffprobe(file: string): Promise<ProbeResult> {
  const args = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams'];
  args.push('-show_chapters', ...audioInput(file), file);
  let stdout: string;
  try {
    ({ stdout } = await exec(process.env.FFPROBE_PATH ?? 'ffprobe', args, PROBE));
  } catch (e) {
    // It gives up on the whole file when it may not open one stream.
    const other = /Codec \(\S+\) not on whitelist/.test(String(e)) && (await probeAround(file));
    if (!other) throw e;
    return other;
  }
  const j = JSON.parse(stdout) as {
    format?: { duration?: string; tags?: Record<string, unknown> };
    streams?: {
      index: number;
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
  };
  const pictures = (j.streams ?? []).filter((s) => s.codec_type === 'video');
  const cover =
    pictures.find((s) => s.disposition?.attached_pic === 1) ??
    pictures.find((s) => s.codec_name === 'mjpeg' || s.codec_name === 'png');
  if (cover) res.cover = cover.index;
  if (audio?.codec_name) res.codec = audio.codec_name;
  if (!audio) res.noAudio = true;
  return res;
}

/** Extract an embedded cover (`cover` of ffprobe) as JPEG. */
export async function extractCover(file: string, stream: number, outJpg: string): Promise<boolean> {
  try {
    const args = ['-y', '-v', 'error', ...audioInput(file), '-threads', '1', '-i', file];
    args.push('-map', `0:${stream}`, '-frames:v', '1', '-q:v', '3', ...ONE_IMAGE, outJpg);
    await inTurn(() => exec(process.env.FFMPEG_PATH ?? 'ffmpeg', args, { timeout: 60_000 }));
    return true;
  } catch {
    return false;
  }
}

/** An image's width / height, or null when it can't be read. */
export async function imageAspect(file: string): Promise<number | null> {
  try {
    const args = ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height'];
    args.push('-of', 'csv=p=0', ...(await imageInput(file)), file);
    const { stdout } = await inTurn(() =>
      exec(process.env.FFPROBE_PATH ?? 'ffprobe', args, { timeout: 30_000 }),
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
    const args = ['-y', '-v', 'error', ...(await imageInput(input)), '-i', input];
    args.push('-vf', atMost(width), ...jpeg(outJpg));
    await inTurn(() => exec(process.env.FFMPEG_PATH ?? 'ffmpeg', args, { timeout: 60_000 }));
    return true;
  } catch {
    return false;
  }
}

/** An image as a WebP of the given width, which takes less than half of what a JPEG does. Whatever `out` is called. */
export async function resizeToWebp(input: string, out: string, width: number): Promise<boolean> {
  try {
    const args = ['-y', '-v', 'error', ...(await imageInput(input)), '-i', input];
    args.push('-vf', atMost(width), '-frames:v', '1', '-c:v', 'libwebp', '-quality', '75');
    args.push('-f', 'webp', out);
    await inTurn(() => exec(process.env.FFMPEG_PATH ?? 'ffmpeg', args, { timeout: 60_000 }));
    return true;
  } catch {
    return false;
  }
}

/** Two sizes of an image as JPEGs, reading it once. False when it can't be made into both. */
export async function resizeImagePair(
  input: string,
  large: { file: string; width: number },
  small: { file: string; width: number },
): Promise<boolean> {
  try {
    const args = ['-y', '-v', 'error', ...(await imageInput(input)), '-i', input];
    args.push(
      '-filter_complex',
      `[0:v]split[a][b];[a]${atMost(large.width)}[large];[b]${atMost(small.width)}[small]`,
    );
    args.push('-map', '[large]', ...jpeg(large.file), '-map', '[small]', ...jpeg(small.file));
    await inTurn(() => exec(process.env.FFMPEG_PATH ?? 'ffmpeg', args, { timeout: 60_000 }));
    return true;
  } catch {
    return false;
  }
}

/** A JPEG's width / height as its own header says it, or null when that isn't found. */
export async function jpegAspect(file: string): Promise<number | null> {
  const b = await readFile(file);
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null;
  // Segment by segment, up to the one that starts the frame.
  for (let p = 2; p + 9 <= b.length && b[p] === 0xff; p += 2 + b.readUInt16BE(p + 2)) {
    const marker = b[p + 1]!;
    // (C4, C8 and CC are among the numbers of frames, and aren't one.)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = b.readUInt16BE(p + 5);
      const width = b.readUInt16BE(p + 7);
      return width && height ? Math.round((width / height) * 1000) / 1000 : null;
    }
    if (marker === 0xda) return null;
  }
  return null;
}
