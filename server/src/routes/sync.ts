import { Router } from 'express';
import { syncPushSchema } from '../../../shared/schemas';
import type { SyncOperation } from '../../../shared/types';
import { authMiddleware, requestIp } from '../auth';
import type { AppConfig } from '../config';
import type { Database } from '../db';
import { AppError } from '../errors';
import { processOperation } from '../operations';
import { buildPullSnapshot } from '../sync';

function safeDeviceId(value: unknown): string {
  const s = String(value ?? '').trim();
  if (s.length < 4 || s.length > 100) throw new AppError(400, 'INVALID_DEVICE', 'Device identifier is not valid.');
  return s;
}

export function syncRoutes(db: Database, config: AppConfig): Router {
  const router = Router();
  router.use(authMiddleware(db));

  router.post('/devices/register', async (req, res, next) => {
    try {
      const p = (req.body ?? {}) as Record<string, any>;
      const id = safeDeviceId(p.id);
      const name = String(p.name || 'Unknown device').trim().slice(0, 120) || 'Unknown device';
      const platform = String(p.platform || '').trim().slice(0, 120) || null;
      await db.query(
        `INSERT INTO devices (id, name, platform, last_user_id, last_seen_at, created_at) VALUES ($1,$2,$3,$4,now(),now())
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, platform = EXCLUDED.platform, last_user_id = EXCLUDED.last_user_id, last_seen_at = now()`,
        [id, name, platform, req.user!.id]
      );
      res.json({ id, registered: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/push', async (req, res, next) => {
    try {
      const parsed = syncPushSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      }
      const { device, operations } = parsed.data;
      // Validate the device descriptor before processing any operation so a bad batch does not partly apply.
      if (device.id.length < 4 || device.id.length > 100) throw new AppError(400, 'INVALID_DEVICE', 'Device identifier is not valid.');
      await db.query(
        `INSERT INTO devices (id, name, platform, last_user_id, last_seen_at, created_at) VALUES ($1,$2,$3,$4,now(),now())
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, platform = EXCLUDED.platform, last_user_id = EXCLUDED.last_user_id, last_seen_at = now()`,
        [device.id, device.name.slice(0, 120), device.platform?.slice(0, 120) ?? null, req.user!.id]
      );

      const results = [];
      for (const raw of operations) {
        const op: SyncOperation = {
          id: raw.id,
          device_id: raw.device_id,
          user_id: raw.user_id,
          type: raw.type as SyncOperation['type'],
          payload: raw.payload,
          created_at: raw.created_at,
          base_version: raw.base_version,
          force: raw.force
        };
        const result = await processOperation(db, op, req.user!, config, requestIp(req));
        results.push(result);
      }
      res.json({ results, server_time: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  router.get('/pull', async (req, res, next) => {
    try {
      const snapshot = await buildPullSnapshot(db, req.user!);
      res.json(snapshot);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
