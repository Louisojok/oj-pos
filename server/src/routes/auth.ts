import { Router } from 'express';
import { z } from 'zod';
import { loginSchema } from '../../../shared/schemas';
import { writeAudit } from '../audit';
import {
  authMiddleware,
  createSession,
  hashPassword,
  loadUserById,
  publicUser,
  requestIp,
  verifyPassword
} from '../auth';
import type { AppConfig } from '../config';
import { one, type Database } from '../db';
import { AppError } from '../errors';
import { rateLimit } from '../middleware';

const changePasswordSchema = z.object({
  current_password: z.string().min(1),
  new_password: z.string().min(8, 'New password must be at least 8 characters').max(200)
});

export function authRoutes(db: Database, config: AppConfig): Router {
  const router = Router();
  const loginLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 20,
    key: (req) => `${requestIp(req) ?? 'unknown'}:${String((req.body as any)?.email ?? '').toLowerCase()}`,
    message: 'Too many sign-in attempts. Wait 15 minutes and try again.'
  });

  router.post('/login', loginLimiter, async (req, res, next) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Enter your email and password.');
      const { email, password } = parsed.data;
      const row = await one<Record<string, any>>(
        db,
        `SELECT u.id, u.password_hash, u.is_active FROM users u WHERE lower(u.email) = lower($1)`,
        [email]
      );
      // Always run a bcrypt comparison to keep response timing similar for unknown emails.
      const dummyHash = '$2a$11$CwTycUXWue0Thq9StjUM0uJ8DPLKXt1FYlwYpQW2G3cAxHfV3qW6a';
      const ok = row ? await verifyPassword(password, row.password_hash) : await verifyPassword(password, dummyHash);
      if (!row || !ok) {
        if (row) {
          await writeAudit(db, {
            user_id: row.id,
            action: 'auth.login_failed',
            entity_type: 'user',
            entity_id: row.id,
            details: { reason: 'bad_password' },
            ip_address: requestIp(req)
          });
        }
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
      }
      if (!row.is_active) throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is deactivated. Contact the owner.');
      const session = await createSession(db, row.id, requestIp(req), String(req.headers['user-agent'] || '').slice(0, 300), config.sessionDays);
      await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [row.id]);
      const user = await loadUserById(db, row.id);
      if (!user) throw new AppError(500, 'LOGIN_FAILED', 'Could not load the employee account.');
      await writeAudit(db, {
        user_id: user.id,
        user_name: user.name,
        action: 'auth.login',
        entity_type: 'user',
        entity_id: user.id,
        details: { role: user.role_key },
        ip_address: requestIp(req)
      });
      res.json({ token: session.token, expires_at: session.expires_at, user: publicUser(user) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', authMiddleware(db), (req, res) => {
    res.json({ user: publicUser(req.user!) });
  });

  router.post('/logout', authMiddleware(db), async (req, res, next) => {
    try {
      await db.query('DELETE FROM sessions WHERE id = $1', [req.sessionId]);
      await writeAudit(db, {
        user_id: req.user!.id,
        user_name: req.user!.name,
        action: 'auth.logout',
        entity_type: 'user',
        entity_id: req.user!.id,
        ip_address: requestIp(req)
      });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/change-password', authMiddleware(db), async (req, res, next) => {
    try {
      const parsed = changePasswordSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Check the password fields.');
      const row = await one<{ password_hash: string }>(db, 'SELECT password_hash FROM users WHERE id = $1', [req.user!.id]);
      if (!row || !(await verifyPassword(parsed.data.current_password, row.password_hash))) {
        throw new AppError(400, 'INVALID_PASSWORD', 'Your current password is incorrect.');
      }
      const hash = await hashPassword(parsed.data.new_password);
      await db.query('UPDATE users SET password_hash = $2, must_change_password = FALSE, updated_at = now() WHERE id = $1', [req.user!.id, hash]);
      // Keep the current session; sign out other sessions after a password change.
      await db.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [req.user!.id, req.sessionId]);
      await writeAudit(db, {
        user_id: req.user!.id,
        user_name: req.user!.name,
        action: 'auth.change_password',
        entity_type: 'user',
        entity_id: req.user!.id,
        ip_address: requestIp(req)
      });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
