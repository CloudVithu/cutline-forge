import { defineConfig } from 'vite';

// Bundles the TypeScript engine into one Node script for the Python parity check.
export default defineConfig({
  logLevel: 'warn',
  build: {
    ssr: 'scripts/parity-runner.ts',
    outDir: '.parity-build',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
  },
});
