import { randomUUID } from 'node:crypto';
import type { Queryable } from './db';

export interface AuditInput {
  user_id?: string | null;
  user_name?: string | null;
  action: string;
  entity_type: string;
  entity_id?: string | null;
  details?: Record<string, unknown>;
  ip_address?: string | null;
  device_id?: string | null;
}

export async function writeAudit(q: Queryable, input: AuditInput): Promise<void> {
  await q.query(
    `INSERT INTO audit_logs (id, user_id, user_name, action, entity_type, entity_id, details, ip_address, device_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)`,
    [
      randomUUID(),
      input.user_id ?? null,
      input.user_name ?? null,
      input.action,
      input.entity_type,
      input.entity_id ?? null,
      JSON.stringify(input.details ?? {}),
      input.ip_address ?? null,
      input.device_id ?? null
    ]
  );
}

export async function writeAuditSafe(q: Queryable, input: AuditInput): Promise<void> {
  try {
    await writeAudit(q, input);
  } catch (err) {
    console.error('[audit] failed to write audit entry:', err);
  }
}
