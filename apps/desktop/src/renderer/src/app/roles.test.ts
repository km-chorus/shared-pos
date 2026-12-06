import { describe, expect, it } from 'vitest';
import { navigationSections } from '../config/navigation.js';
import { validatePasswordChange } from '../auth/authForm.js';
import { validateNewAttendant } from '../pages/Settings/sections/StaffSection.js';
import { ATTENDANT_PATHS, visibleTo } from './RoleRoutes.js';

describe('what an attendant may open', () => {
  const allPaths = navigationSections.flatMap((section) => section.items.map((item) => item.path));

  it('the owner sees every page in the sidebar', () => {
    expect(allPaths.every((path) => visibleTo(true, path))).toBe(true);
  });

  it('an attendant sees only the till, products, stock and sales', () => {
    const seen = allPaths.filter((path) => visibleTo(false, path));
    expect(seen.sort()).toEqual(['/pos', '/products', '/sales', '/stock']);
    for (const path of ['/dashboard', '/reports', '/settings', '/batches', '/stock/receive', '/stock/adjust', '/products/new']) {
      expect(visibleTo(false, path)).toBe(false);
    }
  });

  it('every attendant page except My account is in the sidebar', () => {
    for (const path of ATTENDANT_PATHS) if (path !== '/account') expect(allPaths).toContain(path);
  });
});

describe('adding an attendant', () => {
  const good = { displayName: 'Ama Owusu', username: 'ama', password: 'Counter-2026' };

  it('accepts a sound name, username and password', () => {
    expect(validateNewAttendant(good)).toEqual({});
    expect(validateNewAttendant({ ...good, username: '  AMA ' })).toEqual({});
  });

  it('asks for every field', () => {
    expect(Object.keys(validateNewAttendant({ displayName: ' ', username: '', password: '' })).sort()).toEqual(['displayName', 'password', 'username']);
  });

  it('refuses a bad username', () => {
    expect(validateNewAttendant({ ...good, username: 'am' }).username).toBeDefined();
    expect(validateNewAttendant({ ...good, username: 'ama owusu' }).username).toBeDefined();
    expect(validateNewAttendant({ ...good, username: '.ama' }).username).toBeDefined();
  });

  it('refuses a weak password, or one equal to the username', () => {
    expect(validateNewAttendant({ ...good, password: 'short1A' }).password).toBeDefined();
    expect(validateNewAttendant({ ...good, password: 'alllowercase1' }).password).toBeDefined();
    expect(validateNewAttendant({ ...good, username: 'counter-2026', password: 'Counter-2026' }).password).toBeDefined();
  });
});

describe('changing one\'s own password', () => {
  it('needs the current one, a strong new one that differs, and a matching confirmation', () => {
    expect(validatePasswordChange({ currentPassword: 'Old-pass-2026', newPassword: 'New-pass-2026', confirm: 'New-pass-2026' }, 'ama')).toEqual({});
    expect(validatePasswordChange({ currentPassword: '', newPassword: 'New-pass-2026', confirm: 'New-pass-2026' }, 'ama').currentPassword).toBeDefined();
    expect(validatePasswordChange({ currentPassword: 'Same-pass-2026', newPassword: 'Same-pass-2026', confirm: 'Same-pass-2026' }, 'ama').newPassword).toBeDefined();
    expect(validatePasswordChange({ currentPassword: 'Old-pass-2026', newPassword: 'New-pass-2026', confirm: 'New-pass-2027' }, 'ama').confirm).toBeDefined();
  });
});
