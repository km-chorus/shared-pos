import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHORVEX_LOGO_DATA_URL } from './brand/chorvex-logo';

const desktop = join(__dirname, '..', '..');
const require = createRequire(import.meta.url);

describe('Chorvex POS branding', () => {
  it('the installer is the branded kind: Welcome and Finish pages with the logo, nothing to choose, no admin rights', () => {
    for (const edition of ['drug_store', 'agro_chemicals', 'supermarket']) {
      process.env.POS_EDITION = edition;
      const path = require.resolve(join(desktop, 'electron-builder.config.cjs'));
      delete require.cache[path];
      const config = require(path) as { nsis: Record<string, unknown>; copyright: string; productName: string };
      expect(config.nsis).toMatchObject({ include: 'build/installer.nsh', oneClick: false, perMachine: false, allowElevation: false, allowToChangeInstallationDirectory: false, installerSidebar: 'build/installer-sidebar.bmp', uninstallerSidebar: 'build/installer-sidebar.bmp', deleteAppDataOnUninstall: false });
      expect(config.copyright).toMatch(/^© \d{4} Chorvex POS$/);
      // Every edition's program, taskbar and installer icon is the Chorvex POS mark.
      expect((config as unknown as { win: { icon: string } }).win.icon).toBe('build/icon-chorvex.png');
    }
    delete process.env.POS_EDITION;
  });

  it('the installer picture is a 164 x 314, 24-bit Windows bitmap, as the installer requires', () => {
    const bmp = readFileSync(join(desktop, 'build', 'installer-sidebar.bmp'));
    expect(bmp.subarray(0, 2).toString('latin1')).toBe('BM');
    expect([bmp.readInt32LE(18), bmp.readInt32LE(22), bmp.readUInt16LE(28)]).toEqual([164, 314, 24]);
  });

  it('Chorvex POS is the publisher Windows shows', () => {
    const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as { author: { name: string } };
    expect(pkg.author.name).toBe('Chorvex POS');
  });

  it('the start-up window shows the logo, and may load nothing but that embedded picture', () => {
    expect(CHORVEX_LOGO_DATA_URL).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
    const main = readFileSync(join(__dirname, 'index.ts'), 'utf8');
    expect(main).toMatch(/content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"/);
    expect(main).toMatch(/<img src="\$\{CHORVEX_LOGO_DATA_URL\}" alt="Chorvex POS">/);
  });

  it('the sign-in screens and Application information show the logo, and the editions keep their own names', () => {
    const auth = readFileSync(join(desktop, 'src', 'renderer', 'src', 'auth', 'components', 'AuthLayout.tsx'), 'utf8');
    expect(auth).toMatch(/<ChorvexLogo className="auth-maker" \/>/);
    expect(auth).toMatch(/\{edition\.appName\}/);
    const about = readFileSync(join(desktop, 'src', 'renderer', 'src', 'pages', 'Settings', 'sections', 'AboutSection.tsx'), 'utf8');
    expect(about).toMatch(/<dt>Made by<\/dt>/);
    expect(about).toMatch(/© \{new Date\(\)\.getFullYear\(\)\} Chorvex POS\./);
  });
});
