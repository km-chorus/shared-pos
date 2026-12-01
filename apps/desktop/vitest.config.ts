import { defineConfig } from 'vitest/config';

// Tests compile JSX the same way the app does (tsconfig "jsx": "react-jsx"), so components can be rendered in tests.
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  define: { __APP_VERSION__: JSON.stringify('0.0.0-test') },
  test: {
    include: ['src/**/*.test.ts'],
    // The integration files (src/integration) run the real local API on new SQLite files made for each test file
    // (the API's test set-up), so no database server is needed. Files run one at a time.
    setupFiles: ['../api/src/test/sqlite-setup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
