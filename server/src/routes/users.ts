import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { rolePermissionsSchema, userCreateSchema, userUpdateSchema } from '../../../shared/schemas';
import { OWNER_ONLY_PERMISSIONS, PERMISSIONS, ROLE_IDS } from '../../../shared/permissions';
import { writeAudit } from '../audit';
import { authMiddleware, hashPassword, requirePerm, requestIp } from '../auth';
import type { Database } from '../db';
import { many, one } from '../db';
import { AppError } from '../errors';

async function activeOwnerCount(db: Database, excludeUserId?: string): Promise<number> {
  const row = await one<{ n: number }>(
    db,
    `SELECT count(*)::int AS n FROM users u JOIN user_roles ur ON ur.user_id = u.id
     WHERE ur.role_id = $1 AND u.is_active = TRUE AND ($2::uuid IS NULL OR u.id <> $2::uuid)`,
    [ROLE_IDS.owner, excludeUserId ?? null]
  );
  return Number(row?.n ?? 0);
}

async function listUsers(db: Database) {
  return many(
    db,
    `SELECT u.id, u.name, u.email, u.phone, u.is_active, u.must_change_password, u.last_login_at, u.created_at, u.updated_at,
            r.id AS role_id, r.key AS role_key, r.name AS role_name
     FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
     ORDER BY u.name`
  );
}

async function listRoles(db: Database) {
  const roles = await many<any>(db, 'SELECT * FROM roles ORDER BY CASE key WHEN \'owner\' THEN 0 WHEN \'manager\' THEN 1 WHEN \'attendant\' THEN 2 ELSE 3 END, name');
  const rolePerms = await many<{ role_id: string; key: string }>(
    db,
    'SELECT rp.role_id, p.key FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id'
  );
  const counts = await many<{ role_id: string; n: number }>(db, 'SELECT role_id, count(*)::int AS n FROM user_roles GROUP BY role_id');
  return roles.map((r) => ({
    ...r,
    permissions: rolePerms.filter((rp) => rp.role_id === r.id).map((rp) => rp.key),
    user_count: Number(counts.find((c) => c.role_id === r.id)?.n ?? 0)
  }));
}

export function userRoutes(db: Database): Router {
  const router = Router();
  router.use(authMiddleware(db));

  router.get('/users', requirePerm('users.manage', 'roles.manage'), async (_req, res, next) => {
    try {
      res.json({ users: await listUsers(db) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/users', requirePerm('users.manage'), async (req, res, next) => {
    try {
      const parsed = userCreateSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues.map((i) => i.message).join('; '));
      const p = parsed.data;
      const role = await one<any>(db, 'SELECT * FROM roles WHERE id = $1', [p.role_id]);
      if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'The selected role does not exist.');
      const dup = await one(db, 'SELECT id FROM users WHERE lower(email) = lower($1)', [p.email]);
      if (dup) throw new AppError(409, 'DUPLICATE_EMAIL', 'An employee with this email already exists.');
      const id = randomUUID();
      const hash = await hashPassword(p.password);
      await db.tx(async (q) => {
        await q.query(
          `INSERT INTO users (id, name, email, phone, password_hash, is_active, must_change_password) VALUES ($1,$2,$3,$4,$5,$6,TRUE)`,
          [id, p.name, p.email, p.phone ?? null, hash, p.is_active !== false]
        );
        await q.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)', [id, p.role_id]);
        await writeAudit(q, {
          user_id: req.user!.id,
          user_name: req.user!.name,
          action: 'user.create',
          entity_type: 'user',
          entity_id: id,
          details: { name: p.name, email: p.email, role: role.key },
          ip_address: requestIp(req)
        });
      });
      const users = await listUsers(db);
      res.status(201).json({ user: users.find((u) => u.id === id) });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/users/:id', requirePerm('users.manage'), async (req, res, next) => {
    try {
      const parsed = userUpdateSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues.map((i) => i.message).join('; '));
      const p = parsed.data;
      const id = String(req.params.id);
      const existing = await one<any>(
        db,
        `SELECT u.*, ur.role_id, r.key AS role_key, r.name AS role_name
         FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.id = $1`,
        [id]
      );
      if (!existing) throw new AppError(404, 'USER_NOT_FOUND', 'Employee not found.');
      if (p.role_id) {
        const role = await one<any>(db, 'SELECT * FROM roles WHERE id = $1', [p.role_id]);
        if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'The selected role does not exist.');
      }
      const newRoleId = p.role_id ?? existing.role_id;
      const newActive = p.is_active ?? existing.is_active;
      if (id === req.user!.id && newActive === false) throw new AppError(400, 'SELF_DEACTIVATION', 'You cannot deactivate your own account.');
      if (existing.role_id === ROLE_IDS.owner && (newRoleId !== ROLE_IDS.owner || newActive === false)) {
        const others = await activeOwnerCount(db, id);
        if (others < 1) throw new AppError(400, 'LAST_OWNER', 'At least one active owner account must remain.');
      }
      const hash = p.password ? await hashPassword(p.password) : null;
      await db.tx(async (q) => {
        await q.query(
          `UPDATE users SET name=$2, phone=$3, is_active=$4, updated_at=now()${hash ? ', password_hash=$5, must_change_password=TRUE' : ''} WHERE id=$1`,
          hash ? [id, p.name ?? existing.name, p.phone !== undefined ? p.phone : existing.phone, newActive, hash] : [id, p.name ?? existing.name, p.phone !== undefined ? p.phone : existing.phone, newActive]
        );
        if (p.role_id && p.role_id !== existing.role_id) {
          await q.query('UPDATE user_roles SET role_id = $2, assigned_at = now() WHERE user_id = $1', [id, p.role_id]);
        }
        if (newActive === false || hash) await q.query('DELETE FROM sessions WHERE user_id = $1', [id]);
        await writeAudit(q, {
          user_id: req.user!.id,
          user_name: req.user!.name,
          action: hash ? 'user.reset_password' : 'user.update',
          entity_type: 'user',
          entity_id: id,
          details: {
            name: p.name ?? existing.name,
            role_changed: !!p.role_id && p.role_id !== existing.role_id,
            is_active_before: existing.is_active,
            is_active_after: newActive,
            password_reset: !!hash
          },
          ip_address: requestIp(req)
        });
      });
      const users = await listUsers(db);
      res.json({ user: users.find((u) => u.id === id) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/roles', requirePerm('users.manage', 'roles.manage'), async (_req, res, next) => {
    try {
      res.json({ roles: await listRoles(db), permissions: PERMISSIONS });
    } catch (err) {
      next(err);
    }
  });

  router.put('/roles/:roleId/permissions', requirePerm('roles.manage'), async (req, res, next) => {
    try {
      const parsed = rolePermissionsSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Permissions must be a list of permission keys.');
      const roleId = String(req.params.roleId);
      const role = await one<any>(db, 'SELECT * FROM roles WHERE id = $1', [roleId]);
      if (!role) throw new AppError(404, 'ROLE_NOT_FOUND', 'Role not found.');
      if (role.key === 'owner') throw new AppError(400, 'OWNER_ROLE_LOCKED', 'The owner role always has full access and cannot be limited.');
      const requested = Array.from(new Set(parsed.data.permissions));
      const validKeys = new Set(PERMISSIONS.map((p) => p.key));
      for (const key of requested) {
        if (!validKeys.has(key)) throw new AppError(400, 'UNKNOWN_PERMISSION', `Unknown permission: ${key}`);
        if (OWNER_ONLY_PERMISSIONS.has(key)) throw new AppError(400, 'OWNER_ONLY_PERMISSION', `"${key}" is restricted to the business owner and cannot be granted to another role.`);
      }
      await db.tx(async (q) => {
        await q.query('DELETE FROM role_permissions WHERE role_id = $1', [roleId]);
        for (const key of requested) {
          await q.query(
            'INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE key = $2 ON CONFLICT DO NOTHING',
            [roleId, key]
          );
        }
        await writeAudit(q, {
          user_id: req.user!.id,
          user_name: req.user!.name,
          action: 'role.permissions.update',
          entity_type: 'role',
          entity_id: roleId,
          details: { role: role.key, permissions: requested },
          ip_address: requestIp(req)
        });
      });
      const roles = await listRoles(db);
      res.json({ role: roles.find((r) => r.id === roleId) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
