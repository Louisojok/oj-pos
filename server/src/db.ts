import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

export interface QueryResult<T = any> {
  rows: T[];
  rowCount: number;
}

export interface Queryable {
  query<T = any>(sql: string, params?: any[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
}

export interface Database extends Queryable {
  dialect: 'pglite' | 'pg';
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** Raw handle for PGlite-specific maintenance tasks such as dumpDataDir. */
  raw: unknown;
}

export interface DatabaseOptions {
  databaseUrl?: string;
  pgliteDir?: string;
  memory?: boolean;
  pgSsl?: boolean;
}

function normalizePgliteResult<T>(res: any): QueryResult<T> {
  const rows = (res?.rows ?? []) as T[];
  const rowCount = Number(res?.affectedRows ?? res?.rowCount ?? rows.length);
  return { rows, rowCount: Number.isFinite(rowCount) ? rowCount : rows.length };
}

export async function createDatabase(options: DatabaseOptions): Promise<Database> {
  if (options.databaseUrl) {
    // node-postgres returns NUMERIC and BIGINT as strings by default. Money is handled as JS numbers
    // throughout the API. NUMERIC(16,2) has enough precision for UGX amounts in this business.
    pg.types.setTypeParser(1700, (v: string) => Number(v));
    pg.types.setTypeParser(20, (v: string) => Number(v));
    const pool = new pg.Pool({
      connectionString: options.databaseUrl,
      ssl: options.pgSsl ? { rejectUnauthorized: false } : undefined,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000
    });
    pool.on('error', (err) => {
      console.error('[db] idle PostgreSQL client error:', err.message);
    });

    const wrap = (client: pg.Pool | pg.PoolClient): Queryable => ({
      async query<T = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
        const res = await client.query(sql, params);
        return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
      },
      async exec(sql: string): Promise<void> {
        await client.query(sql);
      }
    });

    return {
      dialect: 'pg',
      raw: pool,
      query: wrap(pool).query,
      exec: wrap(pool).exec,
      async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await fn(wrap(client));
          await client.query('COMMIT');
          return result;
        } catch (err) {
          try {
            await client.query('ROLLBACK');
          } catch {
            /* ignore rollback errors */
          }
          throw err;
        } finally {
          client.release();
        }
      },
      async close(): Promise<void> {
        await pool.end();
      }
    };
  }

  const dir = options.memory ? undefined : options.pgliteDir || './data/pg';
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const pglite = dir ? new PGlite(dir) : new PGlite();
  await pglite.waitReady;

  const q: Queryable = {
    async query<T = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      try {
        const res = await pglite.query(sql, params);
        return normalizePgliteResult<T>(res);
      } catch (err: any) {
        // PGlite accepts $n parameters. Some driver versions want undefined instead of null for missing params.
        throw err;
      }
    },
    async exec(sql: string): Promise<void> {
      await pglite.exec(sql);
    }
  };

  return {
    dialect: 'pglite',
    raw: pglite,
    query: q.query,
    exec: q.exec,
    async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
      return pglite.transaction(async (tx) => {
        const txq: Queryable = {
          async query<U = any>(sql: string, params: any[] = []): Promise<QueryResult<U>> {
            const res = await tx.query(sql, params);
            return normalizePgliteResult<U>(res);
          },
          async exec(sql: string): Promise<void> {
            await tx.exec(sql);
          }
        };
        return fn(txq);
      });
    },
    async close(): Promise<void> {
      await pglite.close();
    }
  };
}

export async function runMigrations(db: Database, migrationsDir = path.resolve(process.cwd(), 'server/migrations')): Promise<string[]> {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );`);
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const applied = new Set((await db.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  const newlyApplied: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    await db.tx(async (q) => {
      await q.exec(sql);
      await q.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    });
    newlyApplied.push(file);
  }
  return newlyApplied;
}

/** SQL helper: single row or null. */
export async function one<T = any>(q: Queryable, sql: string, params: any[] = []): Promise<T | null> {
  const res = await q.query<T>(sql, params);
  return res.rows[0] ?? null;
}

export async function many<T = any>(q: Queryable, sql: string, params: any[] = []): Promise<T[]> {
  const res = await q.query<T>(sql, params);
  return res.rows;
}

export async function run<T = any>(q: Queryable, sql: string, params: any[] = []): Promise<number> {
  const res = await q.query(sql, params);
  return res.rowCount;
}

export function num(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function bool(value: unknown): boolean {
  return value === true || value === 't' || value === 'true' || value === 1 || value === '1';
}

export function iso(value: unknown): string {
  if (!value) return new Date(0).toISOString();
  if (value instanceof Date) return value.toISOString();
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
}

export function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const d = new Date(value as any);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Convert a database row to plain JSON-friendly values (dates to ISO strings, numbers normalised). */
export function serializeRow<T extends Record<string, any>>(row: T, moneyKeys: string[] = []): T {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date) out[key] = value.toISOString();
    else if (moneyKeys.includes(key)) out[key] = num(value);
    else out[key] = value;
  }
  return out as T;
}

export function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as any).code === '23505';
}

export function pgErrorMessage(err: unknown): string {
  if (!err) return 'Unknown database error';
  if (err instanceof Error) return err.message;
  return String(err);
}
