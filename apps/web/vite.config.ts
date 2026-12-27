import { fileURLToPath } from 'node:url';
import { defineConfig, lazyPlugins } from 'vite-plus';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const target = process.env.CARREL_SERVER ?? 'http://localhost:3000';

export default defineConfig({
  plugins: lazyPlugins(() => [react(), tailwindcss()]),
  resolve: {
    alias: [
      // (LangGraph's client brings LangSmith's along.)
      {
        find: /^langsmith(\/.*)?$/,
        replacement: fileURLToPath(import.meta.resolve('@carrel/client/no-langsmith')),
      },
    ],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target, changeOrigin: false },
      '/reader': { target, changeOrigin: false },
      '/healthz': { target, changeOrigin: false },
      '/oauth': { target, changeOrigin: false },
      '/.well-known': { target, changeOrigin: false },
      '/mcp': { target, changeOrigin: false },
    },
  },
  preview: {
    proxy: {
      '/api': { target },
      '/reader': { target },
      '/healthz': { target },
      '/oauth': { target },
      '/.well-known': { target },
      '/mcp': { target },
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
});
