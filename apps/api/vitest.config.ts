import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// TEST_DATABASE_URL may live in the root .env; the database integration tests skip themselves without it.
const rootEnv = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnv) && !process.env.TEST_DATABASE_URL) {
  try {
    process.loadEnvFile(rootEnv);
  } catch {
    // An unreadable .env is reported by the API itself; tests continue without it.
  }
}

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // The database test files share the test databases, so they run one file at a time.
    fileParallelism: false,
    // Password hashing is deliberately slow (scrypt, ~128 MB); give database tests room.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
