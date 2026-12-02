import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Builds the board Custom UI into static/board-ui (the Forge resource path).
export default defineConfig({
  root: resolve(import.meta.dirname, 'src/frontend/board'),
  base: './',
  publicDir: resolve(import.meta.dirname, 'src/frontend/public'),
  oxc: { jsx: { runtime: 'automatic' } },
  logLevel: 'warn',
  build: {
    outDir: resolve(import.meta.dirname, 'static/board-ui'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
});
