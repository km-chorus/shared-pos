import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatBytes, kindLabel, recoveryPasswordProblem, usbLabel, VERIFICATION_LABELS } from './backupApi.js';

describe('backup screen wording', () => {
  it('keeps "created", "verified" and "restore-tested" apart', () => {
    expect(VERIFICATION_LABELS.created.tone).toBe('warning');
    expect(VERIFICATION_LABELS['integrity-verified'].label).toBe('Verified');
    expect(VERIFICATION_LABELS['restore-tested'].label).toBe('Restore-tested');
    expect(VERIFICATION_LABELS.failed.tone).toBe('danger');
  });

  it('never calls a pending USB copy done', () => {
    expect(usbLabel('pending')).toEqual({ label: 'USB copy pending', tone: 'warning' });
    expect(usbLabel('copied').tone).toBe('success');
    expect(usbLabel('failed').tone).toBe('danger');
  });

  it('names the kinds of backup and sizes', () => {
    expect(kindLabel('pre-restore', 'pre-restore')).toMatch(/Safety copy/);
    expect(kindLabel('daily', 'scheduled')).toBe('Daily (scheduled)');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('uses the same recovery password rules as the main process', () => {
    expect(recoveryPasswordProblem('Recovery-Pass-2026', 'Recovery-Pass-2026')).toBeNull();
    expect(recoveryPasswordProblem('abc', 'abc')).not.toBeNull();
  });
});

describe('backup screen (static)', () => {
  const source = readFileSync(join(__dirname, '../pages/Settings/sections/BackupSection.tsx'), 'utf8');
  it('uses the backup service, not placeholder data', () => {
    expect(source).toMatch(/backupApi\.status\(\)/);
    expect(source).not.toMatch(/Not built yet|BACKEND_BACKUP_REQUIREMENTS|nothing was restored/i);
  });
  it('keeps the recovery password out of React state and browser storage', () => {
    expect(source).not.toMatch(/useState[^;\n]*(password|Password)\s*[,)]/);
    expect(source).not.toMatch(/\b(localStorage|sessionStorage)\s*[.[]/);
  });
});
