// Renders each edition's mark (the same drawing as src/renderer/src/components/ui/BrandMark.tsx) to a 256 x 256
// PNG for the installer, the .exe and the shortcuts:  npx electron scripts/make-icons.cjs
// The PNGs are kept in build/; run this again only if the mark changes.
const { app, BrowserWindow } = require('electron');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');

const MARKS = {
  drug_store: { accent: '#176b45', shape: '<path d="M11.5 6.5h5v5h5v5h-5v5h-5v-5h-5v-5h5z" fill="#ffffff"/>' },
  agro_chemicals: { accent: '#4f6b16', shape: '<g fill="#ffffff"><path d="M13 22.5V14h2v8.5z"/><path d="M14 15.5c-4.6 0-6.9-3.2-6.5-7.2 3.9-.1 6.5 2.6 6.5 7.2z"/><path d="M14 13.5c0-4.4 2.7-7.1 6.6-7 .3 4.1-2.2 7-6.6 7z"/></g>' },
};

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true, sandbox: true } });
  for (const [edition, mark] of Object.entries(MARKS)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="256" height="256"><rect width="28" height="28" rx="8" fill="${mark.accent}"/>${mark.shape}</svg>`;
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`)}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const image = await window.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 });
    writeFileSync(join(__dirname, '..', 'build', `icon-${edition}.png`), image.resize({ width: 256, height: 256 }).toPNG());
    console.log(`build/icon-${edition}.png`);
  }
  window.destroy();
  app.quit();
});
