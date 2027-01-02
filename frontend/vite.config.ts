import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';

// https://vitejs.dev/config/ — one file for the dev server, the build and the tests.
export default defineConfig(({ command }) => ({
  plugins: [react()],
  /*
    three.js comes as one file, which every page that adds up two points would
    load whole. Built from its separate files, a page takes only what it uses.
    `three` exactly: its add-ons are found the usual way, and share these files.
  */
  resolve: {
    alias: command === 'build' ? [{ find: /^three$/, replacement: 'three/src/Three.js' }] : []
  },
  css: {
    postcss: { plugins: [tailwindcss(), autoprefixer()] },
  },
  // The file reader loads its unpackers as it needs them, which only modules can.
  worker: { format: 'es' },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  // The assistant's tests read the backend's list of tools, the one file they need outside this folder.
  server: { fs: { allow: ['.', '../backend/app/services/assistant.py'] } },
  test: {
    // Most tests are plain sums. The few that touch storage or draw a component
    // ask for jsdom on their first line: starting it took most of the run.
    environment: 'node',
    // Each test file imports describe/it/expect from 'vitest', so the app's
    // tsconfig needs no extra `types` entry.
    globals: false,
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    // Whole cities are built and driven in some of these. A second or two each on
    // their own, but several times that when every file shares a small build machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reportsDirectory: 'coverage',
      include: ['src/utils/**', 'src/lib/**', 'src/store/**']
    }
  }
}));
