import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { CRITICAL_BYTES, databaseStorage, isDiskFull, LOW_BYTES, storageLevel } from './database/disk-space.js';
import { sqliteFilePath } from '@pos/database';
import { createErrorHandler } from './http/error-handler.js';
import { clientHeaders, memoryLogger, silentLogger, testConfig } from './test/helpers.js';

describe('disk space where the records are kept', () => {
  it('is ok, low (under 1 GB) or critical (under 200 MB)', () => {
    expect(storageLevel(LOW_BYTES + 1).level).toBe('ok');
    expect(storageLevel(LOW_BYTES - 1)).toEqual({ level: 'low', freeMb: 1023 });
    expect(storageLevel(CRITICAL_BYTES - 1).level).toBe('critical');
    expect(storageLevel(null)).toEqual({ level: 'unknown', freeMb: null });
  });

  it('is measured on the database file\'s own drive, and reported by health without any path', async () => {
    const url = process.env.TEST_DATABASE_URL!;
    const measured = await databaseStorage(sqliteFilePath(url));
    expect(['ok', 'low', 'critical']).toContain(measured.level);
    expect(measured.freeMb).toBeGreaterThan(0);
    const config = testConfig({ DATABASE_URL: url });
    const app = createApp({ config, logger: silentLogger, database: createDatabaseGateway(config, silentLogger) });
    const health = await request(app).get('/api/v1/health').set(clientHeaders);
    expect(health.body.data.storage).toEqual({ level: measured.level, freeMb: expect.any(Number) });
    expect(JSON.stringify(health.body)).not.toMatch(/test\.db|AppData|file:/i);
  });

  it('a save refused because the disk is full gets a plain message, never a crash report', async () => {
    expect(isDiskFull(new Error('Raw query failed. Code: `13`. Message: `database or disk is full`'))).toBe(true);
    expect(isDiskFull({ code: 'ENOSPC', message: 'no space left on device, write' })).toBe(true);
    expect(isDiskFull(new Error('CHECK constraint failed'))).toBe(false);
    const { logger, text } = memoryLogger(testConfig());
    const app = express();
    app.get('/save', () => { throw Object.assign(new Error('Invalid `prisma.sale.create()` invocation: database or disk is full'), { code: 'P2010' }); });
    app.use(createErrorHandler(logger));
    const response = await request(app).get('/save');
    expect(response.status).toBe(507);
    expect(response.body).toMatchObject({ code: 'DISK_FULL', message: expect.stringMatching(/disk is full.*nothing was half-saved/) });
    expect(text()).toMatch(/Disk full/);
  });
});
