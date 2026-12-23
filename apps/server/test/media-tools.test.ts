/** What ffmpeg may open: audio and covers of the kinds books have, up to a size. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import type { AppCtx } from '../src/services/context.js';
import { writeCovers } from '../src/worker/import.js';
import { extractCover, ffprobe, imageAspect } from '../src/worker/media-tools.js';

let dir: string;
const at = (name: string) => path.join(dir, name);
const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
const TONE = ['-f', 'lavfi', '-i', 'sine=duration=1:sample_rate=48000'];
const PICTURE = ['-f', 'lavfi', '-i', 'testsrc=s=60x90:d=1:r=2'];

/** A tiny PNG of one colour that says it's this large. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 1;
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.alloc((Math.ceil(width / 8) + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'carrel-media-'));
  ffmpeg(...PICTURE, '-frames:v', '1', at('cover.jpg'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('audio', () => {
  it.each(['mp3', 'm4b', 'm4a', 'flac', 'ogg', 'opus', 'aac'])('reads %s', async (ext) => {
    const type = { m4b: ['-f', 'mp4'], ogg: ['-c:a', 'libvorbis'] }[ext] ?? [];
    ffmpeg(...TONE, ...type, at(`tone.${ext}`));
    expect((await ffprobe(at(`tone.${ext}`))).durationMs).toBeGreaterThan(900);
  });
  it('reads chapters and the cover', async () => {
    writeFileSync(
      at('chapters.txt'),
      ';FFMETADATA1\ntitle=Bells\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=500\ntitle=One\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=500\nEND=1000\ntitle=Two\n',
    );
    const inputs = [...TONE, '-i', at('cover.jpg'), '-i', at('chapters.txt')];
    const maps = ['-map', '0', '-map', '1', '-map_metadata', '2', '-c:v', 'copy'];
    ffmpeg(...inputs, ...maps, '-disposition:v', 'attached_pic', '-f', 'mp4', at('bells.m4b'));
    const p = await ffprobe(at('bells.m4b'));
    expect(p).toMatchObject({ codec: 'aac', tags: { title: 'Bells' } });
    expect(p.chapters.map((c) => c.title)).toEqual(['One', 'Two']);
    expect(await extractCover(at('bells.m4b'), p.cover!, at('bells.jpg'))).toBe(true);
    expect(await imageAspect(at('bells.jpg'))).toBe(0.667);
  });
  it('opens no other kind of file, whatever its name', async () => {
    ffmpeg(...PICTURE, ...TONE, '-c:v', 'ffv1', at('film.avi'));
    copyFileSync(at('film.avi'), at('film.mp3'));
    await expect(ffprobe(at('film.mp3'))).rejects.toThrow(/not on whitelist/);
  });
  it('leaves a video track alone, and reads everything else', async () => {
    const said = 'a=b; c#d \\ e\nand [CHAPTER]\n[CHAPTER]\nTITLE=no';
    const inputs = [...PICTURE, ...TONE, '-i', at('cover.jpg'), '-i', at('chapters.txt')];
    const maps = ['-map', '0', '-map', '1', '-map', '2', '-map_metadata', '3'];
    const video = ['-c:v:0', 'mpeg4', '-c:v:1', 'copy', '-disposition:v:1', 'attached_pic'];
    const tags = ['-metadata', 'artist=Ada Quill', '-metadata', `comment=${said}`];
    ffmpeg(...inputs, ...maps, ...video, ...tags, '-c:a', 'aac', '-f', 'mp4', at('film.m4b'));
    const p = await ffprobe(at('film.m4b'));
    expect(p).toMatchObject({
      codec: 'aac',
      tags: { title: 'Bells', artist: 'Ada Quill', comment: said },
      chapters: [
        { startMs: 0, endMs: 500, title: 'One' },
        { startMs: 500, endMs: 1000, title: 'Two' },
      ],
    });
    expect(Math.abs(p.durationMs - 1000)).toBeLessThan(50);
    expect(await extractCover(at('film.m4b'), p.cover!, at('film.jpg'))).toBe(true);
    expect(await imageAspect(at('film.jpg'))).toBe(0.667);
  });
  it('leaves out a cover of a kind it doesn’t take', async () => {
    ffmpeg(...PICTURE, '-frames:v', '1', at('cover.tiff'));
    const maps = ['-map', '0', '-map', '1', '-c:v', 'copy', '-disposition:v', 'attached_pic'];
    const tags = ['-metadata', 'title=Bells'];
    ffmpeg(...TONE, '-i', at('cover.tiff'), ...maps, ...tags, at('tiff.mp3'));
    const p = await ffprobe(at('tiff.mp3'));
    expect(p).toMatchObject({ codec: 'mp3', tags: { title: 'Bells' }, chapters: [] });
    expect(p.durationMs).toBeGreaterThan(900);
    expect(p.cover).toBeUndefined();
  });
  it('refuses audio of a kind books don’t come in', async () => {
    ffmpeg(...TONE, '-c:a', 'adpcm_ima_qt', '-f', 'mov', at('old.m4b'));
    await expect(ffprobe(at('old.m4b'))).rejects.toThrow(/not on whitelist/);
  });
});

describe('covers', () => {
  const cover = async (name: string, data: Buffer) => {
    const folder = at(name);
    const names = await writeCovers({} as AppCtx, folder, { data, ext: 'png' });
    return { names, files: existsSync(folder) ? readdirSync(folder).sort() : [] };
  };
  it('come in two sizes, also in a folder with a % in its name', async () => {
    const { names, files } = await cover('100%03d', png(3000, 4500));
    expect(names).toEqual({ lg: 'cover.jpg', sm: 'cover-sm.jpg', aspect: 0.667 });
    expect(files).toEqual(['cover-sm.jpg', 'cover.jpg']);
  });
  it('are left out when the image is far too large', async () => {
    expect(await cover('huge', png(16_000, 16_000))).toEqual({ names: null, files: [] });
  });
  it('are left out when it’s no image', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    expect(await cover('drawing', svg)).toEqual({ names: null, files: [] });
  });
});
