import { readFileSync } from 'node:fs';
import { logo } from '@carrel/ui-tokens';
import { expect, it } from 'vite-plus/test';

it('the logo in the apps is the one the icons are made from', () => {
  const svg = readFileSync(new URL('../../mobile/assets/study-nook.svg', import.meta.url), 'utf8');
  expect(svg).toContain(`fill="${logo.tile}"`);
  const parts = [...svg.matchAll(/<path fill="(.*?)" d="(.*?)"/g)].map(([, fill, d]) => ({
    d,
    fill,
  }));
  expect(parts).toEqual(logo.parts);
});
