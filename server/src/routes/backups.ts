import { Router } from 'express';
import multer from 'multer';
import { writeAudit } from '../audit';
import {
  createBackup,
  deleteBackup,
  downloadStoredBackup,
  listBackups,
  restoreStoredBackup,
  restoreUploadedBackup,
  verifyStoredBackup
} from '../backups';
import { authMiddleware, requestIp, requirePerm } from '../auth';
import type { AppConfig } from '../config';
import type { Database } from '../db';
import { AppError } from '../errors';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024, files: 1 } });

export function backupRoutes(db: Database, config: AppConfig): Router {
  const router = Router();
  router.use(authMiddleware(db), requirePerm('backups.manage'));
  const actor = (req: any) => ({ id: req.user.id as string, name: req.user.name as string });

  router.get('/', async (_req, res, next) => {
    try {
      res.json({ backups: await listBackups(db), cloud_configured: !!(config.s3.endpoint && config.s3.bucket && config.s3.accessKeyId && config.s3.secretAccessKey) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', async (req, res, next) => {
    try {
      const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 300) : null;
      const record = await createBackup(db, config, actor(req), { note });
      res.status(201).json({ backup: record, message: record.status === 'completed' ? 'Backup created and verified.' : 'Local backup was verified, but the cloud copy failed. Read the note.' });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/verify', async (req, res, next) => {
    try {
      const result = await verifyStoredBackup(db, config, String(req.params.id));
      await writeAudit(db, { ...actor(req), action: 'backup.verify', entity_type: 'backup', entity_id: String(req.params.id), details: { ok: result.ok, message: result.message }, ip_address: requestIp(req) }).catch(() => undefined);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/download', async (req, res, next) => {
    try {
      const { record, bytes } = await downloadStoredBackup(db, config, String(req.params.id));
      await writeAudit(db, { ...actor(req), action: 'backup.download', entity_type: 'backup', entity_id: record.id, details: { filename: record.filename }, ip_address: requestIp(req) }).catch(() => undefined);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${record.filename.replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
      res.setHeader('Content-Length', String(bytes.length));
      res.end(bytes);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/restore', async (req, res, next) => {
    try {
      if (req.body?.confirm !== 'RESTORE') throw new AppError(400, 'CONFIRMATION_REQUIRED', 'Type RESTORE to confirm replacing all current business data.');
      const result = await restoreStoredBackup(db, config, String(req.params.id), actor(req), req.sessionId);
      res.json({ ...result, message: 'Backup restored successfully.' });
    } catch (err) {
      next(err);
    }
  });

  router.post('/restore-upload', upload.single('file'), async (req, res, next) => {
    try {
      if (req.body?.confirm !== 'RESTORE') throw new AppError(400, 'CONFIRMATION_REQUIRED', 'Type RESTORE to confirm replacing all current business data.');
      if (!req.file) throw new AppError(400, 'FILE_REQUIRED', 'Choose an encrypted .ojbak backup file to restore.');
      const result = await restoreUploadedBackup(db, config, req.file.buffer, actor(req), req.sessionId);
      res.json({ ...result, message: 'Backup file restored successfully.' });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      res.json(await deleteBackup(db, config, String(req.params.id), actor(req)));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
