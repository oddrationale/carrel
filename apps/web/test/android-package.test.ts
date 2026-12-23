import { readFileSync } from 'node:fs';
import { expect, it } from 'vite-plus/test';

// The app under its first name, org.carrel.app, tells people to move when a server's manifest names another one.
it('the web manifest names the Android app', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const id = /package: '([^']+)'/.exec(read('../../mobile/app.config.ts'))![1];
  expect(JSON.parse(read('../public/manifest.webmanifest'))).toMatchObject({
    related_applications: [{ platform: 'play', id }],
  });
});
