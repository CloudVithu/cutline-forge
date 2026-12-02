import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Builds the panel Custom UI into static/panel-ui (the Forge resource path).
export default defineConfig({
  root: resolve(import.meta.dirname, 'src/frontend/panel'),
  base: './',
  publicDir: resolve(import.meta.dirname, 'src/frontend/public'),
  oxc: { jsx: { runtime: 'automatic' } },
  logLevel: 'warn',
  build: {
    outDir: resolve(import.meta.dirname, 'static/panel-ui'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
});
