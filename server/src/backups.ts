import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { writeAudit } from './audit';
import type { AppConfig } from './config';
import { usingDefaultBackupKey } from './config';
import type { Database, Queryable } from './db';
import { AppError } from './errors';
import { getSettings } from './settings';

/** Tables included in a logical backup, in foreign-key-safe insert order. */
export const BACKUP_TABLES = [
  'branches',
  'roles',
  'permissions',
  'role_permissions',
  'users',
  'user_roles',
  'devices',
  'system_settings',
  'categories',
  'subcategories',
  'product_field_definitions',
  'suppliers',
  'products',
  'product_custom_fields',
  'product_images',
  'inventory',
  'customers',
  'stock_movements',
  'sales',
  'sale_items',
  'payments',
  'credit_sales',
  'credit_payments',
  'purchases',
  'purchase_items',
  'supplier_payments',
  'expense_categories',
  'expenses',
  'cash_sessions',
  'cashbook',
  'cash_reconciliations',
  'approvals',
  'audit_logs'
] as const;

const REQUIRED_BACKUP_TABLES = ['branches', 'roles', 'permissions', 'users', 'user_roles', 'system_settings', 'products', 'sales', 'customers'];
const EPHEMERAL_TABLES = ['sessions', 'sync_queue'];

export interface BackupSnapshot {
  format: 'oj-pos-backup';
  version: 1;
  app: string;
  created_at: string;
  tables: Record<string, Array<Record<string, any>>>;
  counts: Record<string, number>;
}

export interface BackupActor {
  id: string | null;
  name: string;
}

const MAGIC = Buffer.from('OJBK1');

function assertBackupKey(config: AppConfig) {
  if (config.isProduction && usingDefaultBackupKey(config)) {
    throw new AppError(500, 'BACKUP_KEY_NOT_CONFIGURED', 'Set BACKUP_ENCRYPTION_KEY to a long private value before using backups in production.');
  }
}

function deriveKey(secret: string, salt: Buffer): Buffer {
  return scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 });
}

export function encryptBackup(plain: Buffer, secret: string): Buffer {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(secret, salt);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, salt, iv, tag, ciphertext]);
}

export function decryptBackup(payload: Buffer, secret: string): Buffer {
  if (payload.length < MAGIC.length + 16 + 12 + 16 + 1) throw new AppError(422, 'INVALID_BACKUP', 'The backup file is too short or damaged.');
  if (!payload.subarray(0, MAGIC.length).equals(MAGIC)) throw new AppError(422, 'INVALID_BACKUP', 'This is not an OJ POS encrypted backup file.');
  let offset = MAGIC.length;
  const salt = payload.subarray(offset, offset + 16);
  offset += 16;
  const iv = payload.subarray(offset, offset + 12);
  offset += 12;
  const tag = payload.subarray(offset, offset + 16);
  offset += 16;
  const ciphertext = payload.subarray(offset);
  try {
    const key = deriveKey(secret, salt);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new AppError(422, 'BACKUP_DECRYPT_FAILED', 'The backup could not be decrypted. The file is damaged or was made with a different encryption key.');
  }
}

export async function exportSnapshot(q: Queryable): Promise<BackupSnapshot> {
  const tables: Record<string, Array<Record<string, any>>> = {};
  const counts: Record<string, number> = {};
  for (const table of BACKUP_TABLES) {
    const res = await q.query(`SELECT * FROM "${table}"`);
    // Round-trip through JSON to normalise dates and JSONB values into plain backup data.
    const plain = JSON.parse(JSON.stringify(res.rows)) as Array<Record<string, any>>;
    tables[table] = plain;
    counts[table] = plain.length;
  }
  return {
    format: 'oj-pos-backup',
    version: 1,
    app: 'OJ Electronic and Phone Accessories POS',
    created_at: new Date().toISOString(),
    tables,
    counts
  };
}

export function decodeBackupBuffer(buffer: Buffer, config: AppConfig): BackupSnapshot {
  const gz = decryptBackup(buffer, config.backupKey);
  let json: string;
  try {
    json = gunzipSync(gz).toString('utf8');
  } catch {
    throw new AppError(422, 'INVALID_BACKUP', 'The backup payload is damaged (decompression failed).');
  }
  let parsed: any;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new AppError(422, 'INVALID_BACKUP', 'The backup payload is not valid JSON.');
  }
  if (parsed?.format !== 'oj-pos-backup' || parsed?.version !== 1 || typeof parsed?.tables !== 'object') {
    throw new AppError(422, 'INVALID_BACKUP', 'The backup format or version is not supported.');
  }
  for (const table of REQUIRED_BACKUP_TABLES) {
    if (!Array.isArray(parsed.tables[table])) throw new AppError(422, 'INVALID_BACKUP', `The backup is missing the required table "${table}".`);
  }
  for (const table of Object.keys(parsed.tables)) {
    if (!(BACKUP_TABLES as readonly string[]).includes(table)) throw new AppError(422, 'INVALID_BACKUP', `The backup contains an unsupported table "${table}".`);
    if (!Array.isArray(parsed.tables[table])) throw new AppError(422, 'INVALID_BACKUP', `The table "${table}" in the backup is not valid.`);
  }
  return parsed as BackupSnapshot;
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function cloudConfigured(config: AppConfig): boolean {
  return !!(config.s3.endpoint && config.s3.bucket && config.s3.accessKeyId && config.s3.secretAccessKey);
}

async function s3Client(config: AppConfig) {
  const { S3Client } = await import('@aws-sdk/client-s3');
  return new S3Client({
    region: config.s3.region || 'auto',
    endpoint: config.s3.endpoint,
    forcePathStyle: config.s3.forcePathStyle,
    credentials: { accessKeyId: config.s3.accessKeyId!, secretAccessKey: config.s3.secretAccessKey! }
  });
}

async function uploadCloud(config: AppConfig, key: string, bytes: Buffer): Promise<void> {
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const client = await s3Client(config);
  await client.send(
    new PutObjectCommand({
      Bucket: config.s3.bucket!,
      Key: key,
      Body: bytes,
      ContentType: 'application/octet-stream',
      ServerSideEncryption: 'AES256'
    })
  );
}

async function downloadCloud(config: AppConfig, key: string): Promise<Buffer> {
  const { GetObjectCommand } = await import('@aws-sdk/client-s3');
  const client = await s3Client(config);
  const res: any = await client.send(new GetObjectCommand({ Bucket: config.s3.bucket!, Key: key }));
  const chunks: Buffer[] = [];
  for await (const chunk of res.Body as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function deleteCloud(config: AppConfig, key: string): Promise<void> {
  if (!cloudConfigured(config)) return;
  const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
  const client = await s3Client(config);
  await client.send(new DeleteObjectCommand({ Bucket: config.s3.bucket!, Key: key }));
}

function backupDir(config: AppConfig): string {
  return path.resolve(process.cwd(), config.backupDir);
}

function backupPath(config: AppConfig, filename: string): string {
  const safe = path.basename(filename);
  return path.join(backupDir(config), safe);
}

function stamp(): string {
  const d = new Date(Date.now() + 3 * 3600 * 1000);
  return d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

export interface BackupVerification {
  ok: boolean;
  message: string;
  table_counts: Record<string, number>;
  snapshot?: BackupSnapshot;
}

/** Verify checksum, decryption, decompression, structure and row counts. Never trust a backup that fails any check. */
export function verifyBackupBuffer(buffer: Buffer, checksum: string, expectedCounts: Record<string, number> | null, config: AppConfig): BackupVerification {
  if (sha256(buffer) !== checksum) {
    return { ok: false, message: 'Checksum mismatch: the backup file has changed or is damaged.', table_counts: {} };
  }
  try {
    const snapshot = decodeBackupBuffer(buffer, config);
    const counts: Record<string, number> = {};
    for (const [table, rows] of Object.entries(snapshot.tables)) counts[table] = rows.length;
    if (expectedCounts && Object.keys(expectedCounts).length > 0) {
      for (const table of REQUIRED_BACKUP_TABLES) {
        if ((counts[table] ?? 0) !== Number(expectedCounts[table] ?? 0)) {
          return { ok: false, message: `Row count mismatch for table "${table}".`, table_counts: counts };
        }
      }
    }
    return { ok: true, message: `Verified: ${Object.values(counts).reduce((s, n) => s + n, 0)} rows in ${Object.keys(counts).length} tables.`, table_counts: counts, snapshot };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Backup verification failed.', table_counts: {} };
  }
}

async function readBackupBytes(config: AppConfig, record: { filename: string; cloud_key?: string | null }): Promise<{ bytes: Buffer; fromCloud: boolean }> {
  const file = backupPath(config, record.filename);
  if (fs.existsSync(file)) return { bytes: fs.readFileSync(file), fromCloud: false };
  if (record.cloud_key && cloudConfigured(config)) {
    return { bytes: await downloadCloud(config, record.cloud_key), fromCloud: true };
  }
  throw new AppError(404, 'BACKUP_FILE_MISSING', 'The backup file is not available on local storage or cloud storage.');
}

export async function createBackup(
  db: Database,
  config: AppConfig,
  actor: BackupActor,
  options?: { note?: string | null; scheduled?: boolean }
) {
  assertBackupKey(config);
  const settings = await getSettings(db);
  const snapshot = await exportSnapshot(db);
  const plain = gzipSync(Buffer.from(JSON.stringify(snapshot), 'utf8'), { level: 6 });
  const encrypted = encryptBackup(plain, config.backupKey);
  const checksum = sha256(encrypted);
  const filename = `oj-backup-${stamp()}-${randomBytes(3).toString('hex')}.ojbak`;
  const dir = backupDir(config);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, filename);
  fs.writeFileSync(file, encrypted);

  // Verify what was actually written to disk before claiming success.
  const verification = verifyBackupBuffer(fs.readFileSync(file), checksum, snapshot.counts, config);
  if (!verification.ok) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
    throw new AppError(500, 'BACKUP_VERIFICATION_FAILED', verification.message);
  }

  let storage: 'local' | 'cloud' | 'local+cloud' = 'local';
  let cloudKey: string | null = null;
  let status: 'completed' | 'failed' = 'completed';
  let note = options?.note ?? null;
  const wantsCloud = !!settings.backup_cloud_enabled;
  if (wantsCloud) {
    if (!cloudConfigured(config)) {
      status = 'failed';
      note = [note, 'Cloud backup is enabled in settings but S3 storage is not configured. The local backup was verified.'].filter(Boolean).join(' ');
    } else {
      cloudKey = `oj-pos-backups/${filename}`;
      try {
        await uploadCloud(config, cloudKey, encrypted);
        // Confirm the object exists and can be read back from separate storage.
        const check = await downloadCloud(config, cloudKey);
        if (sha256(check) !== checksum) throw new Error('uploaded copy checksum mismatch');
        storage = 'local+cloud';
      } catch (err) {
        status = 'failed';
        cloudKey = null;
        note = [note, `Cloud upload failed: ${err instanceof Error ? err.message : 'unknown error'}. The local backup was verified.`].filter(Boolean).join(' ');
      }
    }
  }

  const id = randomUUID();
  const now = new Date().toISOString();
  await db.tx(async (q) => {
    await q.query(
      `INSERT INTO backups (id, filename, size_bytes, checksum, encryption, storage, cloud_key, status, verified_at, table_counts, note, created_by, created_at)
       VALUES ($1,$2,$3,$4,'aes-256-gcm',$5,$6,$7,$8,$9::jsonb,$10,$11,$12)`,
      [id, filename, encrypted.length, checksum, storage, cloudKey, status, status === 'completed' ? now : null, JSON.stringify(snapshot.counts), note, actor.id, now]
    );
    await writeAudit(q, {
      user_id: actor.id,
      user_name: actor.name,
      action: status === 'completed' ? 'backup.create' : 'backup.failed',
      entity_type: 'backup',
      entity_id: id,
      details: { filename, size_bytes: encrypted.length, storage, status, scheduled: !!options?.scheduled, note, table_counts: snapshot.counts }
    });
  });

  return getBackupRecord(db, id);
}

export async function getBackupRecord(db: Queryable, id: string) {
  const res = await db.query(
    `SELECT b.*, u.name AS created_by_name FROM backups b LEFT JOIN users u ON u.id = b.created_by WHERE b.id = $1`,
    [id]
  );
  const row = res.rows[0];
  if (!row) throw new AppError(404, 'BACKUP_NOT_FOUND', 'Backup record not found.');
  return normalizeBackup(row);
}

function normalizeBackup(row: any) {
  return {
    ...row,
    size_bytes: Number(row.size_bytes),
    table_counts: typeof row.table_counts === 'string' ? JSON.parse(row.table_counts) : row.table_counts,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    verified_at: row.verified_at instanceof Date ? row.verified_at.toISOString() : row.verified_at
  };
}

export async function listBackups(db: Queryable) {
  const res = await db.query(
    `SELECT b.*, u.name AS created_by_name FROM backups b LEFT JOIN users u ON u.id = b.created_by ORDER BY b.created_at DESC LIMIT 200`
  );
  return res.rows.map(normalizeBackup);
}

export async function verifyStoredBackup(db: Database, config: AppConfig, id: string) {
  const record = await getBackupRecord(db, id);
  assertBackupKey(config);
  let bytes: Buffer;
  try {
    bytes = (await readBackupBytes(config, record)).bytes;
  } catch (err) {
    await db.query('UPDATE backups SET status = $2, note = COALESCE(note, \'\') || $3 WHERE id = $1', [id, 'failed', ' Verification could not read the backup file.']);
    throw err;
  }
  const result = verifyBackupBuffer(bytes, record.checksum, record.table_counts, config);
  if (result.ok) {
    await db.query('UPDATE backups SET verified_at = now(), status = CASE WHEN status = \'failed\' THEN \'failed\' ELSE \'completed\' END WHERE id = $1', [id]);
  } else {
    await db.query('UPDATE backups SET status = \'failed\', note = COALESCE(note, \'\') || $2 WHERE id = $1', [id, ` Verification failed: ${result.message}`]);
  }
  return { id, ok: result.ok, message: result.message, table_counts: result.table_counts };
}

function ident(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function toParam(value: unknown): any {
  if (value === undefined || value === null) return null;
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

/**
 * Restore a verified backup into an empty business dataset inside one transaction.
 * The backups table is kept, and the restoring user's current session is preserved when possible.
 */
export async function restoreSnapshot(db: Database, config: AppConfig, snapshot: BackupSnapshot, actor: BackupActor, currentSessionId?: string | null) {
  assertBackupKey(config);
  return db.tx(async (q) => {
    const preserved = currentSessionId
      ? (await q.query('SELECT * FROM sessions WHERE id = $1', [currentSessionId])).rows[0] ?? null
      : null;
    // TRUNCATE ... CASCADE also clears tables that reference users (sessions, sync_queue, backups).
    // Backup history and files are separate from the restored dataset, so keep the backup records.
    const keptBackups = (await q.query('SELECT * FROM backups')).rows;

    const truncateList = [...BACKUP_TABLES, ...EPHEMERAL_TABLES].map(ident).join(', ');
    await q.exec(`TRUNCATE TABLE ${truncateList} CASCADE`);

    let inserted = 0;
    for (const table of BACKUP_TABLES) {
      const rows = snapshot.tables[table];
      if (!rows || rows.length === 0) continue;
      const meta = (
        await q.query<{ column_name: string; data_type: string }>(
          `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
          [table]
        )
      ).rows;
      const colType = new Map(meta.map((r) => [r.column_name, r.data_type]));
      const columns = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
      for (const c of columns) {
        if (!colType.has(c)) {
          throw new AppError(422, 'INCOMPATIBLE_BACKUP', `This backup contains a column that this version of the system does not support (${table}.${c}).`);
        }
      }
      if (columns.length === 0) continue;
      const colSql = columns.map(ident).join(', ');
      for (const row of rows) {
        const params = columns.map((c) => {
          const value = row[c];
          if (value === undefined || value === null) return null;
          // JSONB columns must receive valid JSON even when the stored value is a JSON string or number.
          if (colType.get(c) === 'jsonb' || typeof value === 'object') return JSON.stringify(value);
          return value;
        });
        const ph = columns.map((_, i) => `$${i + 1}`).join(', ');
        await q.query(`INSERT INTO ${ident(table)} (${colSql}) VALUES (${ph})`, params);
        inserted++;
      }
    }

    // Re-insert backup history after the cascade truncate. Null out a creator that is not in the restored user table.
    if (keptBackups.length > 0) {
      const restoredUserIds = new Set((await q.query<{ id: string }>('SELECT id FROM users')).rows.map((r) => r.id));
      const backupColumns = Object.keys(keptBackups[0]);
      const colSql = backupColumns.map(ident).join(', ');
      const ph = backupColumns.map((_, i) => `$${i + 1}`).join(', ');
      for (const b of keptBackups) {
        const params = backupColumns.map((c) => {
          const value = b[c];
          if (c === 'created_by' && value && !restoredUserIds.has(value)) return null;
          if (value === undefined || value === null) return null;
          if (c === 'table_counts' || typeof value === 'object') return JSON.stringify(value);
          return value;
        });
        await q.query(`INSERT INTO backups (${colSql}) VALUES (${ph}) ON CONFLICT (id) DO NOTHING`, params);
      }
    }

    let sessionPreserved = false;
    if (preserved) {
      const userStillExists = (await q.query('SELECT 1 FROM users WHERE id = $1', [preserved.user_id])).rows.length > 0;
      if (userStillExists) {
        await q.query(
          `INSERT INTO sessions (id, user_id, token_hash, expires_at, ip_address, user_agent, created_at, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [preserved.id, preserved.user_id, preserved.token_hash, preserved.expires_at, preserved.ip_address ?? null, preserved.user_agent ?? null, preserved.created_at ?? new Date().toISOString(), new Date().toISOString()]
        );
        sessionPreserved = true;
      }
    }
    const actorExists = actor.id ? (await q.query('SELECT 1 FROM users WHERE id = $1', [actor.id])).rows.length > 0 : false;
    await writeAudit(q, {
      user_id: actorExists ? actor.id : null,
      user_name: actor.name,
      action: 'backup.restore',
      entity_type: 'database',
      entity_id: snapshot.created_at,
      details: { backup_created_at: snapshot.created_at, tables: Object.keys(snapshot.tables).length, rows_inserted: inserted, session_preserved: sessionPreserved }
    });
    return { rows_inserted: inserted, tables: Object.keys(snapshot.tables).length, session_preserved: sessionPreserved };
  });
}

export async function restoreStoredBackup(db: Database, config: AppConfig, id: string, actor: BackupActor, currentSessionId?: string | null) {
  const record = await getBackupRecord(db, id);
  const { bytes } = await readBackupBytes(config, record);
  const verification = verifyBackupBuffer(bytes, record.checksum, record.table_counts, config);
  if (!verification.ok || !verification.snapshot) {
    throw new AppError(422, 'BACKUP_VERIFICATION_FAILED', verification.message);
  }
  return restoreSnapshot(db, config, verification.snapshot, actor, currentSessionId);
}

export async function restoreUploadedBackup(db: Database, config: AppConfig, bytes: Buffer, actor: BackupActor, currentSessionId?: string | null) {
  // Uploaded files carry their own checksum inside the authenticated encryption; decode and validate fully before touching data.
  const snapshot = decodeBackupBuffer(bytes, config);
  return restoreSnapshot(db, config, snapshot, actor, currentSessionId);
}

export async function downloadStoredBackup(db: Database, config: AppConfig, id: string) {
  const record = await getBackupRecord(db, id);
  const { bytes } = await readBackupBytes(config, record);
  return { record, bytes };
}

export async function deleteBackup(db: Database, config: AppConfig, id: string, actor: BackupActor) {
  const record = await getBackupRecord(db, id);
  if (record.cloud_key) {
    try {
      await deleteCloud(config, record.cloud_key);
    } catch (err) {
      console.error('[backup] cloud delete failed:', err);
    }
  }
  const file = backupPath(config, record.filename);
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch (err) {
    console.error('[backup] local delete failed:', err);
  }
  await db.tx(async (q) => {
    await q.query('DELETE FROM backups WHERE id = $1', [id]);
    await writeAudit(q, { user_id: actor.id, user_name: actor.name, action: 'backup.delete', entity_type: 'backup', entity_id: id, details: { filename: record.filename } });
  });
  return { id, deleted: true };
}

/** Delete backups older than the retention period, including their separate cloud copies. Returns number removed. */
export async function pruneBackups(db: Database, config: AppConfig, retentionDays: number): Promise<number> {
  const cutoff = new Date(Date.now() - Math.max(1, retentionDays) * 86400000).toISOString();
  const old = (await db.query<any>('SELECT * FROM backups WHERE created_at < $1', [cutoff])).rows;
  let removed = 0;
  for (const row of old) {
    try {
      if (row.cloud_key) await deleteCloud(config, row.cloud_key).catch((e) => console.error('[backup] prune cloud delete:', e));
      const file = backupPath(config, row.filename);
      if (fs.existsSync(file)) fs.unlinkSync(file);
      await db.query('DELETE FROM backups WHERE id = $1', [row.id]);
      removed++;
    } catch (err) {
      console.error('[backup] prune failed for', row.filename, err);
    }
  }
  return removed;
}

/**
 * In-process backup scheduler. It checks every few minutes and creates one backup per day (or on Sunday for weekly)
 * at the configured Uganda hour. It also removes backups older than the retention period.
 * Free hosts that sleep may pause this timer; use the documented external cron trigger for guaranteed schedules.
 */
export function startBackupScheduler(db: Database, config: AppConfig): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const settings = await getSettings(db);
      const retentionDays = Number(settings.backup_retention_days || config.backupRetentionDays);
      await pruneBackups(db, config, retentionDays);
      const schedule = settings.backup_schedule || config.backupSchedule || 'off';
      if (schedule === 'off') return;
      const hour = Number(settings.backup_hour ?? config.backupHour ?? 22);
      const nowKampala = new Date(Date.now() + 3 * 3600 * 1000);
      if (nowKampala.getUTCHours() < hour) return;
      if (schedule === 'weekly' && nowKampala.getUTCDay() !== 0) return;
      const today = nowKampala.toISOString().slice(0, 10);
      const existing = await db.query<any>(
        `SELECT id, created_at, note FROM backups WHERE status = 'completed' AND ((created_at AT TIME ZONE 'UTC') + interval '3 hours')::date = $1::date AND note IS NOT NULL AND note LIKE 'Scheduled%' LIMIT 1`,
        [today]
      );
      if (existing.rows.length > 0) return;
      const actor: BackupActor = { id: null, name: 'Scheduled backup' };
      const record = await createBackup(db, config, actor, { note: `Scheduled ${schedule} backup`, scheduled: true });
      console.log(`[backup] scheduled ${schedule} backup ${record.filename}: ${record.status}`);
    } catch (err) {
      console.error('[backup] scheduler error:', err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  // Delay the first check slightly so startup is not blocked.
  const first = setTimeout(() => void tick(), 15_000);
  const timer = setInterval(() => void tick(), 5 * 60_000);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
