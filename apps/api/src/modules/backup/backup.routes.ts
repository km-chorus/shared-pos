import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { sendSuccess } from '../../http/responses.js';
import { validate, validated } from '../../http/request-validation.js';
import { AppError } from '../../http/errors.js';
import { requireOwner } from '../../middleware/authenticate.js';
import type { AuthService } from '../auth/auth.service.js';
import type { BackupService } from './backup.service.js';
import type { CloudBackupService } from './cloud/cloud.service.js';

/**
 * /api/v1/backups. Owner session required for everything except reading restore progress: a restore ends
 * every session (the restored database has its own), and the screen must still be able to show the result.
 * That route reveals only the job's steps and outcome and, like every route, needs the app's client secret.
 *
 * Paths (USB folder, a chosen backup file) only ever come from Electron main's native pickers; the page
 * cannot type one in (main forwards dialog results only).
 */

const idParams = z.object({ id: z.string().regex(/^[a-z0-9-]{10,80}$/, 'Not a valid backup id.') }).strict();
const settingsSchema = z
  .object({
    schedule: z.object({ enabled: z.boolean().optional(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 20:00.').optional() }).strict().optional(),
    retention: z.object({
      daily: z.number().int().min(7, 'Keep at least 7 daily backups.').max(365).optional(),
      monthly: z.number().int().min(0).max(120).optional(),
    }).strict().optional(),
  })
  .strict();
const verifySchema = z.object({ level: z.enum(['integrity', 'restore-test']).default('integrity') }).strict();
const usbSchema = z.object({ folder: z.string().min(3).max(260) }).strict();
const preflightSchema = z
  .union([
    z.object({ backupId: z.string().regex(/^[a-z0-9-]{10,80}$/), password: z.string().min(1).max(128).optional() }).strict(),
    z.object({ filePath: z.string().min(3).max(260), from: z.enum(['usb', 'file']), password: z.string().min(1).max(128).optional() }).strict(),
  ]);
const restoreSchema = z.object({ token: z.string().regex(/^[a-f0-9]{48}$/), confirmation: z.literal('RESTORE', { errorMap: () => ({ message: 'Type RESTORE to confirm.' }) }) }).strict();
const historyQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).strict();

const cloudUploadSchema = z.object({ backupId: z.string().regex(/^[a-z0-9-]{10,80}$/).optional() }).strict();
const cloudPreflightSchema = z.object({ fileId: z.string().regex(/^[A-Za-z0-9_-]{10,200}$/, 'Not a valid cloud backup.'), password: z.string().min(1).max(128).optional() }).strict();

export function createBackupRouter(backups: BackupService, auth: AuthService, cloud?: CloudBackupService): Router {
  const router = Router();

  // Progress of a restore: readable after the restore has ended the session that started it.
  router.get('/restore/job', (_request, response) => sendSuccess(response, backups.restoreJob(), 'Restore progress'));

  router.use(requireOwner(auth));

  router.get('/status', async (_request, response) => sendSuccess(response, await backups.status(), 'Backup status'));
  router.get('/', async (_request, response) => sendSuccess(response, await backups.list(), 'Backups'));
  router.get('/history', validate({ query: historyQuery }), async (_request, response) => {
    sendSuccess(response, await backups.history(validated<{ limit: number }>(response, 'query').limit), 'Backup history');
  });
  router.post('/', async (_request, response) => sendSuccess(response, await backups.backupNow('manual'), 'Backup made and verified', 201));
  router.put('/settings', validate({ body: settingsSchema }), async (_request, response) => {
    sendSuccess(response, await backups.updateSettings(validated<z.infer<typeof settingsSchema>>(response, 'body') as never), 'Backup settings saved');
  });
  router.post('/usb', validate({ body: usbSchema }), async (_request, response) => {
    sendSuccess(response, await backups.configureUsb(validated<{ folder: string }>(response, 'body').folder), 'USB backup folder set');
  });
  router.delete('/usb', async (_request, response) => {
    await backups.clearUsb();
    sendSuccess(response, null, 'USB backup folder removed');
  });
  router.post('/usb/copy', async (_request, response) => sendSuccess(response, await backups.copyToUsbNow(), 'USB copy finished'));
  router.post('/restore/preflight', validate({ body: preflightSchema }), async (_request, response) => {
    const body = validated<z.infer<typeof preflightSchema>>(response, 'body');
    const source = 'backupId' in body ? { backupId: body.backupId } : { filePath: body.filePath, from: body.from };
    sendSuccess(response, await backups.preflight(source, body.password), 'The backup passed every check');
  });
  router.post('/restore', validate({ body: restoreSchema }), async (_request, response) => {
    sendSuccess(response, await backups.startRestore(validated<{ token: string }>(response, 'body').token), 'Restore started', 202);
  });
  router.post('/restore/recover', async (_request, response) => {
    await backups.recoverInterrupted();
    sendSuccess(response, null, 'The safety backup was put back');
  });
  if (cloud) {
    // Google Drive (Task 16C). Credentials never arrive over HTTP: Electron main hands them over directly.
    router.get('/cloud/status', async (_request, response) => {
      let status = await cloud.status();
      // First look after connecting: fetch the account name and storage figures once.
      if (status.state === 'connected' && !status.account) {
        await cloud.refreshAccount();
        status = await cloud.status();
      }
      sendSuccess(response, status, 'Google Drive status');
    });
    router.post('/cloud/upload', validate({ body: cloudUploadSchema }), async (_request, response) => {
      sendSuccess(response, await cloud.uploadNow(validated<{ backupId?: string }>(response, 'body').backupId), 'Uploads queued');
    });
    router.post('/cloud/retry', async (_request, response) => sendSuccess(response, await cloud.retryFailed(), 'Failed uploads queued again'));
    router.get('/cloud/backups', async (_request, response) => sendSuccess(response, await cloud.list(), 'Cloud backups'));
    router.post('/cloud/restore/preflight', validate({ body: cloudPreflightSchema }), async (_request, response) => {
      const body = validated<{ fileId: string; password?: string }>(response, 'body');
      sendSuccess(response, await cloud.preflightRestore(body.fileId, body.password), 'The cloud backup passed every check');
    });
  }
  router.get('/:id', validate({ params: idParams }), async (_request, response) => {
    sendSuccess(response, await backups.get(validated<{ id: string }>(response, 'params').id), 'Backup');
  });
  router.post('/:id/verify', validate({ params: idParams, body: verifySchema }), async (_request, response) => {
    const { id } = validated<{ id: string }>(response, 'params');
    sendSuccess(response, await backups.verify(id, validated<{ level: 'integrity' | 'restore-test' }>(response, 'body').level), 'Backup checked');
  });
  return router;
}

/** Paths that keep working while a restore runs: health, backup status and restore progress and recovery. */
const MAINTENANCE_OPEN = [/^\/api\/v1\/health$/, /^\/api\/v1\/network\/status$/, /^\/api\/v1\/backups\/status$/, /^\/api\/v1\/backups\/restore\/(job|recover)$/, /^\/api\/v1\/auth\/state$/];

/**
 * During a restore, every other request is refused: nothing may read or change data that is being replaced.
 * Outside a restore, requests that may change data are counted so a restore can wait for them to finish.
 */
export function maintenanceGuard(backups: BackupService): RequestHandler {
  return (request, response, next) => {
    // Match the full address: inside the API router, request.path no longer includes /api/v1.
    const path = request.originalUrl.split('?')[0] ?? '';
    if (backups.maintenance && !MAINTENANCE_OPEN.some((pattern) => pattern.test(path))) {
      return next(new AppError(503, 'MAINTENANCE', 'Data is being restored from a backup. Changes are paused until it has finished.'));
    }
    if (request.method !== 'GET') {
      const done = backups.trackWrite();
      response.on('finish', done);
      response.on('close', done);
    }
    return next();
  };
}
