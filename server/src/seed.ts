import { randomUUID } from 'node:crypto';
import { defaultAppSettings } from '../../shared/calc';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, ROLE_IDS } from '../../shared/permissions';
import type { AppConfig } from './config';
import { hashPassword } from './auth';
import type { Database, Queryable } from './db';

export const DEFAULT_BRANCH_ID = '20000000-0000-4000-8000-000000000001';

const INITIAL_CATEGORIES: Array<[string, string]> = [
  ['Smartphones', 'Phones and smartphone devices'],
  ['Phone Accessories', 'General phone accessories'],
  ['Chargers', 'Phone and device chargers'],
  ['USB Cables', 'USB and charging cables'],
  ['Earphones', 'Earphones and headsets'],
  ['Screen Protectors', 'Tempered glass and screen guards'],
  ['Phone Covers', 'Cases, covers and pouches'],
  ['Power Banks', 'Portable power banks'],
  ['Solar Panels', 'Solar panels and solar kits'],
  ['Solar Batteries', 'Solar and storage batteries'],
  ['Computer Accessories', 'Computer and laptop accessories'],
  ['Memory Cards', 'Memory cards and flash storage'],
  ['Electrical Accessories', 'Electrical fittings and accessories'],
  ['Other Products', 'Other products']
];

const INITIAL_EXPENSE_CATEGORIES = [
  'Rent',
  'Electricity',
  'Internet',
  'Transport',
  'Salaries',
  'Repairs',
  'Business Supplies',
  'Bank Charges',
  'Other Operating Expenses'
];

async function setSeedMarker(q: Queryable, key: string, value: unknown) {
  await q.query(
    `INSERT INTO system_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (key) DO NOTHING`,
    [key, JSON.stringify(value)]
  );
}

async function hasSeedMarker(q: Queryable, key: string): Promise<boolean> {
  const res = await q.query('SELECT 1 FROM system_settings WHERE key = $1', [key]);
  return res.rows.length > 0;
}

async function ensureUser(
  q: Queryable,
  input: { id: string; name: string; email: string; password: string; roleId: string; mustChange: boolean }
) {
  const existing = await q.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = lower($1)', [input.email]);
  if (existing.rows[0]) {
    // Make sure an existing user still has a role assignment.
    const hasRole = await q.query('SELECT 1 FROM user_roles WHERE user_id = $1', [existing.rows[0].id]);
    if (!hasRole.rows[0]) {
      await q.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)', [existing.rows[0].id, input.roleId]);
    }
    return existing.rows[0].id;
  }
  const hash = await hashPassword(input.password);
  await q.query(
    `INSERT INTO users (id, name, email, password_hash, is_active, must_change_password) VALUES ($1,$2,$3,$4,TRUE,$5)`,
    [input.id, input.name, input.email.toLowerCase(), hash, input.mustChange]
  );
  await q.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)', [input.id, input.roleId]);
  return input.id;
}

/**
 * Idempotent first-run bootstrap. Creates system roles, permissions, default branch, default settings,
 * initial categories and the owner account. Existing business data and owner changes are never overwritten.
 */
export async function seedDatabase(db: Database, config: AppConfig): Promise<{ ownerId: string | null; seeded: boolean }> {
  return db.tx(async (q) => {
    const existingOwner = await q.query<{ id: string }>(
      `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE ur.role_id = $1 LIMIT 1`,
      [ROLE_IDS.owner]
    );
    const alreadySeeded = existingOwner.rows.length > 0;

    // Roles
    const roles: Array<{ id: string; key: string; name: string; description: string }> = [
      { id: ROLE_IDS.owner, key: 'owner', name: 'Owner', description: 'Full access to the whole business.' },
      { id: ROLE_IDS.manager, key: 'manager', name: 'Manager', description: 'Runs daily operations with configurable access.' },
      { id: ROLE_IDS.attendant, key: 'attendant', name: 'Shop Attendant', description: 'Sells, registers customers and requests credit approval.' }
    ];
    for (const r of roles) {
      await q.query(
        `INSERT INTO roles (id, key, name, description, is_system) VALUES ($1,$2,$3,$4,TRUE)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description`,
        [r.id, r.key, r.name, r.description]
      );
    }

    // Permissions
    for (const p of PERMISSIONS) {
      const existing = await q.query<{ id: string }>('SELECT id FROM permissions WHERE key = $1', [p.key]);
      if (existing.rows[0]) {
        await q.query(
          `UPDATE permissions SET name=$2, description=$3, group_name=$4, owner_only=$5 WHERE key=$1`,
          [p.key, p.name, p.description, p.group_name, p.owner_only]
        );
      } else {
        await q.query(
          `INSERT INTO permissions (id, key, name, description, group_name, owner_only) VALUES ($1,$2,$3,$4,$5,$6)`,
          [randomUUID(), p.key, p.name, p.description, p.group_name, p.owner_only]
        );
      }
    }

    // Owner always has every permission. Other roles get their defaults only on first creation.
    await q.query(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT $1, id FROM permissions ON CONFLICT DO NOTHING`,
      [ROLE_IDS.owner]
    );
    for (const roleKey of ['manager', 'attendant'] as const) {
      const roleId = ROLE_IDS[roleKey];
      const count = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM role_permissions WHERE role_id = $1', [roleId]);
      const n = Number(count.rows[0]?.n ?? 0);
      if (n === 0) {
        for (const key of DEFAULT_ROLE_PERMISSIONS[roleKey]) {
          await q.query(
            `INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE key = $2 ON CONFLICT DO NOTHING`,
            [roleId, key]
          );
        }
      }
    }

    // Default branch
    const branchCount = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM branches');
    if (Number(branchCount.rows[0]?.n ?? 0) === 0) {
      await q.query(
        `INSERT INTO branches (id, name, location, phone, is_active, is_default) VALUES ($1,$2,$3,$4,TRUE,TRUE)`,
        [DEFAULT_BRANCH_ID, 'Alero Main Shop', 'Alero Town Board, Nwoya District', null]
      );
    }

    // Default settings (only add missing keys).
    const defaults = defaultAppSettings();
    for (const [key, value] of Object.entries(defaults)) {
      await q.query(
        `INSERT INTO system_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now()) ON CONFLICT (key) DO NOTHING`,
        [key, JSON.stringify(value)]
      );
    }

    // Owner account
    const ownerId = await ensureUser(q, {
      id: randomUUID(),
      name: config.owner.name,
      email: config.owner.email,
      password: config.owner.password,
      roleId: ROLE_IDS.owner,
      mustChange: !config.isProduction && false
    });

    // Optional demo staff for initial setup and training. Disable with SEED_DEMO_STAFF=false.
    if (config.seedDemoStaff) {
      await ensureUser(q, {
        id: randomUUID(),
        name: 'Shop Manager',
        email: config.manager.email,
        password: config.manager.password,
        roleId: ROLE_IDS.manager,
        mustChange: false
      });
      await ensureUser(q, {
        id: randomUUID(),
        name: 'Shop Attendant',
        email: config.attendant.email,
        password: config.attendant.password,
        roleId: ROLE_IDS.attendant,
        mustChange: false
      });
    }

    // Initial categories: inserted once, then the owner can freely edit/delete them.
    if (!(await hasSeedMarker(q, 'seed.categories'))) {
      for (const [name, description] of INITIAL_CATEGORIES) {
        await q.query(
          `INSERT INTO categories (id, name, description, is_active) VALUES ($1,$2,$3,TRUE) ON CONFLICT (lower(name)) DO NOTHING`,
          [randomUUID(), name, description]
        );
      }
      await setSeedMarker(q, 'seed.categories', { applied: true });
    }

    if (!(await hasSeedMarker(q, 'seed.expense_categories'))) {
      for (const name of INITIAL_EXPENSE_CATEGORIES) {
        await q.query(
          `INSERT INTO expense_categories (id, name, description, is_active) VALUES ($1,$2,$3,TRUE) ON CONFLICT (lower(name)) DO NOTHING`,
          [randomUUID(), name, 'Operating expense']
        );
      }
      await setSeedMarker(q, 'seed.expense_categories', { applied: true });
    }

    return { ownerId, seeded: !alreadySeeded };
  });
}
