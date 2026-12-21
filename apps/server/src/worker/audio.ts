/**
 * ffmpeg steps for narration: decode each clip to PCM (its exact length is the clip's duration),
 * write one AAC file per chapter (clips + pauses), then join chapters into an M4B with chapter
 * markers and the cover.
 */
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export const SAMPLE_RATE = 44_100;
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000; // s16le mono

const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';

export function runFfmpeg(
  args: string[],
  opts: {
    input?: (stdin: NodeJS.WritableStream) => Promise<void>;
    capture?: boolean;
    timeoutMs?: number;
  } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegBin(), args, {
      stdio: [opts.input ? 'pipe' : 'ignore', opts.capture ? 'pipe' : 'ignore', 'pipe'],
    });
    const out: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), opts.timeoutMs ?? 30 * 60_000);
    p.stdout?.on('data', (d: Buffer) => out.push(d));
    p.stderr?.on('data', (d: Buffer) => {
      err = (err + d.toString()).slice(-4000);
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else
        reject(
          new Error(`ffmpeg exited with ${code}: ${err.trim().split('\n').slice(-3).join(' ')}`),
        );
    });
    if (opts.input && p.stdin) {
      p.stdin.on('error', () => {}); // EPIPE if ffmpeg dies; reported by 'close'
      opts.input(p.stdin).then(
        () => p.stdin!.end(),
        (e) => {
          p.kill('SIGKILL');
          reject(e);
        },
      );
    }
  });
}

/** Decode an audio file to 44.1 kHz mono s16le PCM. */
export async function decodeToPcm(file: string): Promise<Buffer> {
  return runFfmpeg(
    [
      '-v',
      'error',
      '-i',
      file,
      '-ac',
      '1',
      '-ar',
      String(SAMPLE_RATE),
      '-f',
      's16le',
      '-acodec',
      'pcm_s16le',
      'pipe:1',
    ],
    {
      capture: true,
      timeoutMs: 10 * 60_000,
    },
  );
}

export const pcmDurationMs = (pcm: Buffer) => Math.round(pcm.length / BYTES_PER_MS);

/** Decoded length of an audio clip in ms (sample-exact, unlike container durations). */
export async function clipDurationMs(file: string): Promise<number> {
  return pcmDurationMs(await decodeToPcm(file));
}

function silence(ms: number): Buffer {
  const n = Math.round(ms * BYTES_PER_MS);
  return Buffer.alloc(n - (n % 2));
}

function writeChunk(stdin: NodeJS.WritableStream, buf: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    if (stdin.write(buf)) return resolve();
    const done = (e?: Error) => {
      stdin.off('drain', done);
      stdin.off('error', done);
      if (e) reject(e);
      else resolve();
    };
    stdin.once('drain', done);
    stdin.once('error', done);
  });
}

/**
 * One chapter file: the clips in order, `gapMs` of silence after each (the timeline chapterSpans()
 * assumes), and `tailMs` more at the end. Returns the chapter's length in ms.
 */
export async function writeChapterAudio(
  clips: string[],
  gapMs: number,
  tailMs: number,
  outFile: string,
): Promise<number> {
  let totalBytes = 0;
  await runFfmpeg(
    [
      '-v',
      'error',
      '-y',
      '-f',
      's16le',
      '-ar',
      String(SAMPLE_RATE),
      '-ac',
      '1',
      '-i',
      'pipe:0',
      '-c:a',
      'aac',
      '-b:a',
      '64k',
      '-movflags',
      '+faststart',
      outFile,
    ],
    {
      input: async (stdin) => {
        for (const clip of clips) {
          const pcm = await decodeToPcm(clip);
          const pcmEven = pcm.length % 2 ? pcm.subarray(0, pcm.length - 1) : pcm;
          await writeChunk(stdin, pcmEven);
          const gap = silence(gapMs);
          await writeChunk(stdin, gap);
          totalBytes += pcmEven.length + gap.length;
        }
        const tail = silence(tailMs);
        await writeChunk(stdin, tail);
        totalBytes += tail.length;
      },
    },
  );
  return Math.round(totalBytes / BYTES_PER_MS);
}

const metaEscape = (s: string) => s.replace(/[\\=;#\n]/g, (c) => (c === '\n' ? ' ' : `\\${c}`));

export interface M4bChapter {
  file: string;
  title: string;
  startMs: number;
  endMs: number;
}

/** Join chapter files (same codec settings) into one M4B with chapter markers, tags and cover art. */
export async function writeM4b(opts: {
  chapters: M4bChapter[];
  outFile: string;
  workDir: string;
  tags: Record<string, string>;
  coverJpg?: string | null;
}): Promise<void> {
  const list = path.join(opts.workDir, 'concat.txt');
  await writeFile(
    list,
    opts.chapters.map((c) => `file '${c.file.replace(/'/g, "'\\''")}'`).join('\n') + '\n',
  );
  const meta = path.join(opts.workDir, 'chapters.txt');
  let m = ';FFMETADATA1\n';
  for (const [k, v] of Object.entries(opts.tags)) m += `${k}=${metaEscape(v)}\n`;
  for (const c of opts.chapters)
    m += `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${c.startMs}\nEND=${c.endMs}\ntitle=${metaEscape(c.title)}\n`;
  await writeFile(meta, m);
  const args = ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-i', meta];
  if (opts.coverJpg) args.push('-i', opts.coverJpg);
  args.push('-map', '0:a', '-map_metadata', '1', '-map_chapters', '1');
  if (opts.coverJpg) args.push('-map', '2:v', '-c:v', 'mjpeg', '-disposition:v:0', 'attached_pic');
  args.push('-c:a', 'copy', '-movflags', '+faststart', '-f', 'mp4', opts.outFile);
  await runFfmpeg(args, { timeoutMs: 2 * 3600_000 });
}
