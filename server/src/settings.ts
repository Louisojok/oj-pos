import { defaultAppSettings } from '../../shared/calc';
import type { AppSettings } from '../../shared/types';
import type { Queryable } from './db';
import { AppError } from './errors';

export async function getSettings(q: Queryable): Promise<AppSettings> {
  const defaults = defaultAppSettings();
  const rows = (await q.query<{ key: string; value: any }>('SELECT key, value FROM system_settings')).rows;
  const result: Record<string, any> = { ...defaults };
  for (const row of rows) {
    if (row.key in defaults) {
      const def = (defaults as any)[row.key];
      const val = row.value;
      if (typeof def === 'object' && def !== null && !Array.isArray(def) && typeof val === 'object' && val !== null) {
        result[row.key] = { ...def, ...val };
      } else if (Array.isArray(def)) {
        result[row.key] = Array.isArray(val) ? val : def;
      } else if (typeof def === 'number') {
        const n = Number(val);
        result[row.key] = Number.isFinite(n) ? n : def;
      } else if (typeof def === 'boolean') {
        result[row.key] = !!val;
      } else {
        result[row.key] = val ?? def;
      }
    }
  }
  result.currency = 'UGX';
  return result as AppSettings;
}

export async function updateSettings(q: Queryable, values: Record<string, unknown>, userId: string): Promise<AppSettings> {
  for (const [key, value] of Object.entries(values)) {
    await q.query(
      `INSERT INTO system_settings (key, value, updated_at, updated_by) VALUES ($1, $2::jsonb, now(), $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [key, JSON.stringify(value), userId]
    );
  }
  return getSettings(q);
}

export async function getDefaultBranchId(q: Queryable): Promise<string> {
  const res = await q.query<{ id: string }>(
    `SELECT id FROM branches WHERE is_active = TRUE ORDER BY is_default DESC, created_at ASC LIMIT 1`
  );
  const id = res.rows[0]?.id;
  if (!id) throw new AppError(500, 'NO_BRANCH', 'No active business branch is configured.');
  return id;
}

export async function getBranch(q: Queryable, branchId?: string | null): Promise<{ id: string } | null> {
  if (!branchId) return null;
  const res = await q.query<{ id: string }>(`SELECT id FROM branches WHERE id = $1 AND is_active = TRUE`, [branchId]);
  return res.rows[0] ?? null;
}
