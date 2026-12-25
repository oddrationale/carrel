import { API_LEVEL, API_LEVEL_HEADER } from '@carrel/client';
import { chromium } from 'playwright-core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite-plus';
import { expect, test } from 'vite-plus/test';

// A twenty-second silent PCM file. Media requests and seeking go through Chromium's real decoder.
const seconds = 20;
const bytesPerSecond = 16_000;
const wave = Buffer.alloc(44 + seconds * bytesPerSecond);
wave.write('RIFF', 0);
wave.writeUInt32LE(wave.length - 8, 4);
wave.write('WAVEfmt ', 8);
wave.writeUInt32LE(16, 16);
wave.writeUInt16LE(1, 20);
wave.writeUInt16LE(1, 22);
wave.writeUInt32LE(8000, 24);
wave.writeUInt32LE(bytesPerSecond, 28);
wave.writeUInt16LE(2, 32);
wave.writeUInt16LE(16, 34);
wave.write('data', 36);
wave.writeUInt32LE(wave.length - 44, 40);

test('a real media element recovers from an offline seek to another part', async ({
  onTestFinished,
}) => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'carrel-player-test-'));
  onTestFinished(() => rm(cacheDir, { recursive: true, force: true }));
  const server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    cacheDir,
    optimizeDeps: { noDiscovery: true, include: ['react', '@tanstack/react-query'] },
    server: { host: '127.0.0.1', port: 0, ws: false },
    plugins: [
      {
        name: 'player-test',
        configureServer({ middlewares }) {
          middlewares.use((req, res, next) => {
            const path = req.url?.split('?')[0];
            if (path === '/player-test') {
              res.setHeader('Content-Type', 'text/html');
              return res.end(`
                <button id="play">Play</button><button id="seek">Seek</button>
                <script type="module">
                  import { audio } from '/src/audio/engine.ts';
                  await audio.load('fixture', { autoplay: false });
                  play.onclick = () => audio.play();
                  seek.onclick = () => audio.seek(26_375);
                </script>`);
            }
            if (path?.startsWith('/fixture/')) {
              const start = Number(req.headers.range?.match(/^bytes=(\d+)-/)?.[1] ?? 0);
              const part = wave.subarray(start);
              res.writeHead(req.headers.range ? 206 : 200, {
                [API_LEVEL_HEADER]: String(API_LEVEL),
                'Accept-Ranges': 'bytes',
                'Cache-Control': 'no-store',
                'Content-Type': 'audio/wav',
                'Content-Length': part.length,
                ...(req.headers.range
                  ? { 'Content-Range': `bytes ${start}-${wave.length - 1}/${wave.length}` }
                  : {}),
              });
              return res.end(req.method === 'HEAD' ? undefined : part);
            }
            if (!path?.startsWith('/api/v1/')) return next();
            res.setHeader('Content-Type', 'application/json');
            res.setHeader(API_LEVEL_HEADER, String(API_LEVEL));
            if (path.endsWith('/audio')) {
              return res.end(
                JSON.stringify({
                  durationMs: 2 * seconds * 1000,
                  chapters: [],
                  tracks: [0, 1].map((i) => ({
                    url: `/fixture/${i}.wav`,
                    startMs: i * seconds * 1000,
                    durationMs: seconds * 1000,
                  })),
                }),
              );
            }
            if (path.endsWith('/progress/fixture')) {
              req.resume();
              return res.end('null');
            }
            return res.end(JSON.stringify({ id: 'fixture', title: 'Test audiobook' }));
          });
        },
      },
    ],
  });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || chromium.executablePath(),
  });
  try {
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === 'string') throw new Error('No test server address');
    const context = await browser.newContext();
    const page = await context.newPage();
    const faults: string[] = [];
    page.on('pageerror', (error) => faults.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400)
        faults.push(`${response.status()} ${new URL(response.url()).pathname}`);
    });
    await page.goto(`http://127.0.0.1:${address.port}/player-test`);
    const snapshot = async () => {
      return page.evaluate(() => {
        const { __carrelAudio: audio } = window as unknown as {
          __carrelAudio: typeof import('../src/audio/engine').audio;
        };
        return audio?.getSnapshot();
      });
    };
    try {
      await expect.poll(async () => (await snapshot())?.tracks.length).toBe(2);
    } catch (cause) {
      throw new Error(`The player fixture didn’t load. ${faults.join('\n')}`, { cause });
    }
    // Real playback: a busy runner needs more than the default 1 s to start it and get this far.
    const playback = { timeout: 10_000 };
    await page.getByRole('button', { name: 'Play' }).click();
    await expect.poll(async () => (await snapshot())?.positionMs, playback).toBeGreaterThan(500);
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Seek' }).click();
    await expect.poll(async () => (await snapshot())?.reconnecting).toBe(true);
    expect(await snapshot()).toMatchObject({ positionMs: 26_375, playing: false });
    await context.setOffline(false);
    await expect.poll(async () => (await snapshot())?.positionMs, playback).toBeGreaterThan(26_600);
    expect(await snapshot()).toMatchObject({ reconnecting: false, playing: true, error: null });
  } finally {
    await browser.close();
    await server.close();
  }
}, 30_000);
