import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

const desktopDirectory = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@pos/shared-validation'] })],
    define: {
      __API_DEV_ENTRY__: JSON.stringify(resolve(desktopDirectory, '../api/dist/server.js')),
      __ENV_FILE__: JSON.stringify(resolve(desktopDirectory, '../../.env')),
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    root: resolve(desktopDirectory, 'src/renderer'),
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