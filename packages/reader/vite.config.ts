import { resolve } from 'node:path';
import { defineConfig } from 'vite-plus';

// Builds the standalone reader (reader.html + assets) into dist/ with relative URLs,
// so the folder works wherever it is served (the server mounts it at /reader/).
//
// The tests are tasks here rather than package.json scripts so that they run at the same time and a pass
// is remembered until something they use changes: every file a test reads (tracked by vp), the built
// reader, and the versions of Node, playwright-core and its Chromium. `mise run test:fresh` ignores that.
const tests = [
  'render',
  'scroll',
  'jump',
  'read-along',
  'pages',
  'pages-selection',
  'pages-voice',
  'fixed',
  'hostile',
  'loading',
  'fonts',
  'pdf',
  'pdf-highlights',
  'pdf-loading',
  'pdf-search',
  'bookmarks',
  'highlights',
  'phone',
];
const testTasks = Object.fromEntries(
  tests.map((name) => [
    `test:${name}`,
    {
      command: `node test/${name}.test.mjs`,
      cache: {
        input: [
          { auto: true },
          'dist/**',
          { pattern: 'pnpm-lock.yaml', base: 'workspace' as const },
          { pattern: 'mise.toml', base: 'workspace' as const },
          { pattern: '!data/**', base: 'workspace' as const },
        ],
        output: [], // the screenshots
        env: ['CHROMIUM', 'PLAYWRIGHT_CORE', 'PLAYWRIGHT_BROWSERS_PATH', 'XDG_CACHE_HOME'],
      },
    },
  ]),
);

export default defineConfig({
  run: {
    tasks: {
      ...testTasks,
      test: {
        command: 'echo "reader tests passed"',
        dependsOn: Object.keys(testTasks),
        cache: false,
      },
    },
  },
  base: './',
  input: { reader: resolve(import.meta.dirname, 'reader.html') },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    sourcemap: true,
  },
  server: { port: 55610, strictPort: false, fs: { allow: ['../..'] } },
});
