import { readdirSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vite-plus/test';
import web from '../package.json';
import { AuthFrame } from '../src/routes/auth';

// It listens to the browser's storage as soon as it is imported.
vi.mock('../src/lib/places', () => ({ newSession: () => {} }));

const apps = new URL('../../', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, apps), 'utf8');

describe('the version the apps show', () => {
  it('is the web package’s own, in full', () => {
    const page = renderToStaticMarkup(<AuthFrame title="Sign in">{null}</AuthFrame>);
    expect(page).toContain(`Carrel ${web.version} · open source, MIT licence`);
  });

  it('is never written by hand', () => {
    for (const root of ['web/src/', 'mobile/src/'])
      for (const file of readdirSync(new URL(root, apps), { recursive: true, encoding: 'utf8' })) {
        if (!/\.tsx?$/.test(file)) continue;
        const text = source(root + file);
        expect(text, root + file).not.toMatch(/Carrel\s+v?\d+\.\d+|· open source/);
      }
  });

  it('ends both settings screens', () => {
    expect(source('web/src/routes/settings.tsx')).toContain('{ABOUT}');
    expect(source('mobile/src/app/(tabs)/settings.tsx')).toContain(
      '{aboutLine(Constants.expoConfig?.version)}',
    );
  });
});
