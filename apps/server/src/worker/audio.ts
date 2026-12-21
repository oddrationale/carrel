/** Runs ffmpeg (FFMPEG_PATH, else `ffmpeg` on the PATH). */
import { spawn } from 'node:child_process';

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
