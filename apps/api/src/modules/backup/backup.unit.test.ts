import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import { BackupAuthError, BackupFormatError, createBackupKey, decryptFile, encryptToFile, keyFromPassword, readHeader } from './backup.crypto.js';
import { decide, dueSlot } from './backup.schedule.js';
import { BackupService } from './backup.service.js';
import { acquireLock, type BackupManifest } from './backup.store.js';
import { DumpInspector } from './backup.mysql.js';

const FAST = { N: 2 ** 14, r: 8, p: 1 };
const DUMP = '-- MySQL dump 10.13\n--\nCREATE TABLE `products` (\n  `id` char(36)\n);\nINSERT INTO `products` VALUES (\'Paracetamol 500mg\');\n-- Dump completed\n';
const meta = { backupId: 'ds-daily-20261118-200000-abcdef', edition: 'drug-store', createdAt: '2026-11-18T20:00:00.000Z', database: 'drug_store_db', appVersion: '0.1.0', migrations: ['20261117190200_init'] };

class Collect extends Writable {
  text = '';
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void) { this.text += chunk.toString('utf8'); done(); }
}

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(join(tmpdir(), 'pos-backup-unit-')); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('backup encryption', () => {
  it('round-trips, and the file contains no plaintext', async () => {
    const key = await createBackupKey('Recovery-Pass-2026', FAST);
    const file = join(dir, 'a.posbk');
    await encryptToFile(Readable.from([DUMP]), file, key, meta);
    const raw = await fs.readFile(file);
    expect(raw.subarray(0, 8).toString()).toBe('POSBKUP1');
    expect(raw.includes(Buffer.from('Paracetamol'))).toBe(false);
    const out = new Collect();
    await decryptFile(file, key, out);
    expect(out.text).toBe(DUMP);
  });

  it('opens on another computer with only the recovery password (no stored key)', async () => {
    const original = await createBackupKey('Recovery-Pass-2026', FAST);
    const file = join(dir, 'a.posbk');
    await encryptToFile(Readable.from([DUMP]), file, original, meta);
    // A new installation: nothing but the file and the password.
    const { header } = await readHeader(file);
    const rebuilt = await keyFromPassword('Recovery-Pass-2026', header.kdf);
    expect(rebuilt.keyId).toBe(header.keyId);
    const out = new Collect();
    await decryptFile(file, rebuilt, out);
    expect(out.text).toBe(DUMP);
    // The wrong password gives a different key, refused before any decryption.
    const wrong = await keyFromPassword('Wrong-Pass-2026', header.kdf);
    await expect(decryptFile(file, wrong, new Collect())).rejects.toBeInstanceOf(BackupAuthError);
  });

  it('uses a fresh salt and nonce per backup', async () => {
    const key = await createBackupKey('Recovery-Pass-2026', FAST);
    await encryptToFile(Readable.from([DUMP]), join(dir, 'a.posbk'), key, meta);
    await encryptToFile(Readable.from([DUMP]), join(dir, 'b.posbk'), key, { ...meta, backupId: 'ds-daily-20261119-200000-abcdef' });
    const [a, b] = await Promise.all([readHeader(join(dir, 'a.posbk')), readHeader(join(dir, 'b.posbk'))]);
    expect(a.header.hkdfSalt).not.toBe(b.header.hkdfSalt);
    expect(a.header.iv).not.toBe(b.header.iv);
    expect(a.header.kdf.salt).toBe(b.header.kdf.salt);
  });

  it('detects a changed byte in the data, the tag or the header', async () => {
    const key = await createBackupKey('Recovery-Pass-2026', FAST);
    const file = join(dir, 'a.posbk');
    await encryptToFile(Readable.from([DUMP]), file, key, meta);
    const raw = await fs.readFile(file);
    const headerEnd = 12 + raw.readUInt32BE(8);
    for (const [label, position] of [['data', headerEnd + 5], ['tag', raw.length - 3]] as const) {
      const damaged = Buffer.from(raw);
      damaged[position] = damaged[position]! ^ 0xff;
      await fs.writeFile(join(dir, `${label}.posbk`), damaged);
      await expect(decryptFile(join(dir, `${label}.posbk`), key, new Collect())).rejects.toBeInstanceOf(BackupAuthError);
    }
    // Change the edition in the header (keeping valid JSON): the header is authenticated.
    const header = raw.subarray(12, headerEnd).toString('utf8').replace('"drug-store"', '"agro-chemi"');
    const forged = Buffer.concat([raw.subarray(0, 12), Buffer.from(header), raw.subarray(headerEnd)]);
    await fs.writeFile(join(dir, 'forged.posbk'), forged);
    await expect(decryptFile(join(dir, 'forged.posbk'), key, new Collect())).rejects.toBeInstanceOf(BackupAuthError);
  });

  it('rejects files that are not backups, cut short, or from an unknown format', async () => {
    await fs.writeFile(join(dir, 'x.posbk'), 'hello world, this is not a backup');
    await expect(readHeader(join(dir, 'x.posbk'))).rejects.toBeInstanceOf(BackupFormatError);
    const key = await createBackupKey('Recovery-Pass-2026', FAST);
    await encryptToFile(Readable.from([DUMP]), join(dir, 'a.posbk'), key, meta);
    const raw = await fs.readFile(join(dir, 'a.posbk'));
    await fs.writeFile(join(dir, 'short.posbk'), raw.subarray(0, raw.length - 40));
    await expect(decryptFile(join(dir, 'short.posbk'), key, new Collect())).rejects.toBeInstanceOf(BackupAuthError);
    const future = Buffer.from(raw.toString('latin1').replace('"format":1', '"format":9'), 'latin1');
    await fs.writeFile(join(dir, 'future.posbk'), future);
    await expect(readHeader(join(dir, 'future.posbk'))).rejects.toThrow(/format this version/);
  });
});

describe('dump inspection', () => {
  const inspect = async (text: string) => {
    const inspector = new DumpInspector();
    await new Promise<void>((resolve, reject) => { Readable.from([text]).pipe(inspector).on('finish', resolve).on('error', reject); });
    return inspector.result();
  };
  it('accepts a complete dump and lists its tables', async () => {
    expect(await inspect(DUMP)).toEqual({ ok: true, problems: [], tables: ['products'] });
  });
  it('flags a cut-short dump and statements acting outside the database', async () => {
    expect((await inspect(DUMP.replace('-- Dump completed\n', ''))).problems.join(' ')).toMatch(/incomplete/);
    expect((await inspect(DUMP.replace('INSERT', 'USE `mysql`;\nGRANT ALL ON *.* TO x;\nINSERT'))).ok).toBe(false);
    expect((await inspect('hello')).ok).toBe(false);
  });
});

describe('schedule', () => {
  const at = (text: string) => new Date(text);
  it('finds the most recent slot in local time', () => {
    expect(dueSlot(at('2026-11-18T21:00:00'), '20:00')).toBe('2026-11-18');
    expect(dueSlot(at('2026-11-18T19:59:00'), '20:00')).toBe('2026-11-17');
    expect(dueSlot(at('2026-11-18T00:05:00'), '20:00')).toBe('2026-11-17');
  });
  it('runs once per slot, catches up after the app was closed, and survives clock changes', () => {
    const none = { lastScheduledDate: null, retry: null };
    expect(decide(at('2026-11-18T20:01:00'), '20:00', none).run).toBe('2026-11-18');
    expect(decide(at('2026-11-18T22:00:00'), '20:00', { lastScheduledDate: '2026-11-18', retry: null }).run).toBeNull();
    // Closed at 8 PM on the 18th and 19th; opened on the 20th at 9 AM: one catch-up, for the 19th.
    expect(decide(at('2026-11-20T09:00:00'), '20:00', { lastScheduledDate: '2026-11-17', retry: null }).run).toBe('2026-11-19');
    // Clock set back a day: the due slot is not newer than what was done, so nothing runs twice.
    expect(decide(at('2026-11-17T21:00:00'), '20:00', { lastScheduledDate: '2026-11-18', retry: null }).run).toBeNull();
    expect(decide(at('2026-11-18T19:00:00'), '20:00', { lastScheduledDate: '2026-11-17', retry: null }).nextAt).toEqual(at('2026-11-18T20:00:00'));
  });
  it('retries after a failure, then stops after three attempts', () => {
    const now = at('2026-11-18T20:05:00');
    expect(decide(now, '20:00', { lastScheduledDate: '2026-11-17', retry: { date: '2026-11-18', attempts: 1, nextAt: '2026-11-18T20:20:00' } }).run).toBeNull();
    expect(decide(at('2026-11-18T20:21:00'), '20:00', { lastScheduledDate: '2026-11-17', retry: { date: '2026-11-18', attempts: 1, nextAt: at('2026-11-18T20:20:00').toISOString() } }).run).toBe('2026-11-18');
    expect(decide(at('2026-11-18T23:00:00'), '20:00', { lastScheduledDate: '2026-11-17', retry: { date: '2026-11-18', attempts: 3, nextAt: at('2026-11-18T20:50:00').toISOString() } }).run).toBeNull();
  });
});

describe('lock file', () => {
  it('lets one operation in at a time and takes over a stale lock', async () => {
    const file = join(dir, 'operation.lock');
    const release = await acquireLock(file, 'backup');
    expect(release).not.toBeNull();
    expect(await acquireLock(file, 'backup')).toBeNull();
    await release!();
    await fs.writeFile(file, JSON.stringify({ pid: 999_999, operation: 'backup', at: new Date().toISOString() }));
    expect(await acquireLock(file, 'restore')).not.toBeNull();
  });
});

describe('retention', () => {
  const service = () => new BackupService({ config: { edition: 'drug-store', BACKUP_ROOT: dir, APP_VERSION: '0.1.0' }, database: {} as never, logger: pino({ level: 'silent' }) });
  async function fake(svc: BackupService, kind: BackupManifest['kind'], createdAt: string, level: BackupManifest['verification']['level'] = 'integrity-verified') {
    const id = `ds-${kind}-${createdAt.replace(/[^0-9]/g, '').slice(0, 14)}-aaaaaa`;
    const file = join(kind, `${id}.posbk`);
    await fs.writeFile(svc.paths.backupFile(file), 'x');
    await svc.store.saveManifest({ id, kind, edition: 'drug-store', database: 'drug_store_db', createdAt, scheduledFor: null, trigger: kind === 'pre-restore' ? 'pre-restore' : 'scheduled', appVersion: '0.1.0', formatVersion: 1, encryption: 'x', keyId: 'k', migrations: [], file, size: 1, sha256: 'a'.repeat(64), tables: 1, verification: { level, checkedAt: null, message: null }, usb: { status: 'not-configured', copiedAt: null, message: null }, cloud: { status: 'not-configured', fileId: null, uploadedAt: null, message: null } });
    return id;
  }

  it('keeps the newest daily backups, archives one per month, keeps safety backups', async () => {
    const svc = service();
    await svc.init();
    await svc.updateSettings({ retention: { daily: 7, monthly: 2 } });
    const ids: string[] = [];
    // 10 daily backups spread over Sept, Oct and Nov; plus a safety backup from August.
    for (const date of ['2026-09-05', '2026-09-20', '2026-10-03', '2026-10-15', '2026-11-01', '2026-11-05', '2026-11-08', '2026-11-11', '2026-11-14', '2026-11-17']) ids.push(await fake(svc, 'daily', `${date}T20:00:00.000Z`));
    const safety = await fake(svc, 'pre-restore', '2026-08-01T10:00:00.000Z');
    const result = await svc.applyRetention();
    const left = await svc.store.manifests();
    expect(left.filter((m) => m.kind === 'daily')).toHaveLength(7);
    expect(left.filter((m) => m.kind === 'monthly').map((m) => m.createdAt.slice(0, 7)).sort()).toEqual(['2026-09', '2026-10']);
    expect(left.some((m) => m.id === safety)).toBe(true);
    expect(result.deleted).toHaveLength(1);
    // Deleted means the file is gone too; promoted files moved into monthly/.
    for (const id of result.deleted) await expect(fs.stat(join(svc.paths.dir, 'daily', `${id}.posbk`))).rejects.toThrow();
    for (const manifest of left) await expect(fs.stat(svc.paths.backupFile(manifest.file))).resolves.toBeTruthy();
  });

  it('never deletes the newest or the only verified backup', async () => {
    const svc = service();
    await svc.init();
    await svc.updateSettings({ retention: { daily: 7, monthly: 0 } });
    // The newest eight are damaged ("failed"); only the oldest is verified.
    const onlyGood = await fake(svc, 'daily', '2026-10-01T20:00:00.000Z');
    for (let day = 10; day < 18; day += 1) await fake(svc, 'daily', `2026-11-${day}T20:00:00.000Z`, 'failed');
    await svc.applyRetention();
    expect((await svc.store.manifests()).some((m) => m.id === onlyGood)).toBe(true);
  });
});
