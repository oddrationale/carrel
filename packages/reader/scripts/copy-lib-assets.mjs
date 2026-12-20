// The library build (tsc → dist/lib) imports ../vendor/foliate-js/*.js and loads
// ../fonts/*.woff2 relative to itself, so mirror those folders next to dist/lib.
// Also make dist/index.html an alias of dist/reader.html so /reader/ works.
import { cpSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
cpSync(resolve(root, 'vendor/foliate-js'), resolve(root, 'dist/vendor/foliate-js'), {
  recursive: true,
  filter: (src) => !src.endsWith('.patch'),
});
cpSync(resolve(root, 'fonts'), resolve(root, 'dist/fonts'), { recursive: true });
const html = resolve(root, 'dist/reader.html');
if (existsSync(html)) copyFileSync(html, resolve(root, 'dist/index.html'));
console.log('[reader] copied vendor/ and fonts/ into dist/');
