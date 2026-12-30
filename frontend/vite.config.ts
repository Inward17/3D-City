import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';

// https://vitejs.dev/config/ — one file for the dev server, the build and the tests.
export default defineConfig({
  plugins: [react()],
  css: {
    postcss: { plugins: [tailwindcss(), autoprefixer()] },
  },
  // The file reader loads its unpackers as it needs them, which only modules can.
  worker: { format: 'es' },
  optimizeDeps: {
    exclude: ['lucide-react'],
  },
  test: {
    // jsdom because the stores and localRepo touch localStorage and
    // crypto.randomUUID; none of the tests render React components.
    environment: 'jsdom',
    // Each test file imports describe/it/expect from 'vitest', so the app's
    // tsconfig needs no extra `types` entry.
    globals: false,
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reportsDirectory: 'coverage',
      include: ['src/utils/**', 'src/lib/**', 'src/store/**']
    }
  }
});
