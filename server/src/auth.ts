import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { NextFunction, Request, Response } from 'express';
import type { Queryable } from './db';
import { AppError } from './errors';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role_id: string;
  role_key: string;
  role_name: string;
  is_active: boolean;
  must_change_password: boolean;
  last_login_at: string | null;
  permissions: Set<string>;
  permission_list: string[];
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 11);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(password, hash);
  } catch {
    return false;
  }
}

export function createSessionToken(): string {
  return randomBytes(32).toString('hex');
}

export async function createSession(q: Queryable, userId: string, ip: string | null, userAgent: string | null, days: number) {
  const token = createSessionToken();
  const expires = new Date(Date.now() + days * 86400000);
  await q.query('DELETE FROM sessions WHERE expires_at < now()');
  await q.query(
    `INSERT INTO sessions (id, user_id, token_hash, expires_at, ip_address, user_agent) VALUES ($1,$2,$3,$4,$5,$6)`,
    [randomUUID(), userId, hashToken(token), expires.toISOString(), ip, userAgent]
  );
  return { token, expires_at: expires.toISOString() };
}

export async function loadPermissions(q: Queryable, roleId: string): Promise<string[]> {
  const res = await q.query<{ key: string }>(
    `SELECT p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = $1 ORDER BY p.key`,
    [roleId]
  );
  return res.rows.map((r) => r.key);
}

export async function loadUserById(q: Queryable, userId: string): Promise<AuthUser | null> {
  const res = await q.query(
    `SELECT u.id, u.name, u.email, u.phone, u.is_active, u.must_change_password, u.last_login_at,
            r.id AS role_id, r.key AS role_key, r.name AS role_name
     FROM users u
     JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.id = ur.role_id
     WHERE u.id = $1`,
    [userId]
  );
  const row = res.rows[0];
  if (!row) return null;
  const perms = await loadPermissions(q, row.role_id);
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    role_id: row.role_id,
    role_key: row.role_key,
    role_name: row.role_name,
    is_active: !!row.is_active,
    must_change_password: !!row.must_change_password,
    last_login_at: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
    permissions: new Set(perms),
    permission_list: perms
  };
}

export function publicUser(user: AuthUser) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role_id: user.role_id,
    role_key: user.role_key,
    role_name: user.role_name,
    is_active: user.is_active,
    must_change_password: user.must_change_password,
    last_login_at: user.last_login_at,
    permissions: user.permission_list
  };
}

export function hasPerm(user: AuthUser | undefined | null, permission: string): boolean {
  return !!user && (user.role_key === 'owner' || user.permissions.has(permission));
}

export function requestIp(req: Request): string | null {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) return forwarded.split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || null;
}

/** Express middleware: require a valid session. Sessions are opaque random tokens stored hashed in the database. */
export function authMiddleware(q: Queryable) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
      const res = await q.query(
        `SELECT s.id AS session_id, s.user_id, s.expires_at
         FROM sessions s WHERE s.token_hash = $1`,
        [hashToken(token)]
      );
      const session = res.rows[0];
      if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Your session is not valid. Please sign in again.');
      if (new Date(session.expires_at).getTime() <= Date.now()) {
        await q.query('DELETE FROM sessions WHERE id = $1', [session.session_id]);
        throw new AppError(401, 'SESSION_EXPIRED', 'Your session has expired. Please sign in again.');
      }
      const user = await loadUserById(q, session.user_id);
      if (!user || !user.is_active) throw new AppError(401, 'ACCOUNT_DISABLED', 'This account is not active.');
      req.user = user;
      req.sessionId = session.session_id;
      req.clientIp = requestIp(req);
      // Throttled last_seen update; avoids a write on every request.
      q.query(`UPDATE sessions SET last_seen_at = now() WHERE id = $1 AND last_seen_at < now() - interval '5 minutes'`, [session.session_id]).catch(() => undefined);
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requirePerm(...permissions: string[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) return next(new AppError(401, 'UNAUTHENTICATED', 'Please sign in to continue.'));
    const ok = permissions.some((p) => hasPerm(user, p));
    if (!ok) return next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'));
    next();
  };
}

export function requireAllPerms(...permissions: string[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) return next(new AppError(401, 'UNAUTHENTICATED', 'Please sign in to continue.'));
    if (!permissions.every((p) => hasPerm(user, p))) {
      return next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action.'));
    }
    next();
  };
}
