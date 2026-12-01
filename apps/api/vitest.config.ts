import { defineConfig } from 'vitest/config';

// The tests never read the repository's .env: every test file gets its own new SQLite database files
// (src/test/sqlite-setup.ts), so no real installation's data can be reached.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/test/sqlite-setup.ts'],
    // Database tests write their own files; running files one at a time keeps timings predictable.
    fileParallelism: false,
    // Password hashing is deliberately slow (scrypt, ~128 MB) and backups encrypt and verify real files:
    // give database tests room, so a busy computer does not fail them (a real hang still fails).
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
