import { resolve } from 'node:path';
import { defineConfig } from 'vite-plus';

// Builds the standalone reader (reader.html + assets) into dist/ with relative URLs,
// so the folder works wherever it is served (the server mounts it at /reader/).
export default defineConfig({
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
