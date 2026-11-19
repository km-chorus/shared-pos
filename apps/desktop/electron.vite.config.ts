import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

const desktopDirectory = fileURLToPath(new URL('.', import.meta.url));
const { version } = JSON.parse(readFileSync(resolve(desktopDirectory, 'package.json'), 'utf8')) as { version: string };

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@pos/shared-validation'] })],
    define: {
      __API_DEV_ENTRY__: JSON.stringify(resolve(desktopDirectory, '../api/dist/server.js')),
      __ENV_FILE__: JSON.stringify(resolve(desktopDirectory, '../../.env')),
      __DEV_MIGRATIONS_DIR__: JSON.stringify(resolve(desktopDirectory, '../../packages/database/prisma/migrations')),
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    root: resolve(desktopDirectory, 'src/renderer'),
    define: { __APP_VERSION__: JSON.stringify(version) },
    plugins: [react({}), tailwindcss()],
    resolve: {
      alias: {
        '@': resolve(desktopDirectory, 'src/renderer/src'),
      },
    },
    build: {
      outDir: resolve(desktopDirectory, 'out/renderer'),
      emptyOutDir: true,
    },
  },
});