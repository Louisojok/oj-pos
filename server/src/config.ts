export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  databaseUrl: string;
  pgliteDir: string;
  pgSsl: boolean;
  corsOrigins: string[];
  sessionDays: number;
  backupKey: string;
  backupDir: string;
  backupRetentionDays: number;
  backupSchedule: 'off' | 'daily' | 'weekly';
  backupHour: number;
  s3: {
    endpoint?: string;
    region: string;
    bucket?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    forcePathStyle: boolean;
  };
  serveStatic: boolean;
  seedDemoStaff: boolean;
  owner: { email: string; password: string; name: string };
  manager: { email: string; password: string };
  attendant: { email: string; password: string };
}

const DEV_BACKUP_KEY = 'oj-electronics-development-backup-key-change-this-in-production-2026';

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

export function getConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  return {
    nodeEnv,
    isProduction,
    port: Number(env.PORT || (isProduction ? 3000 : 4000)),
    databaseUrl: (env.DATABASE_URL || '').trim(),
    pgliteDir: env.PGLITE_DIR || './data/pg',
    pgSsl: bool(env.PGSSL, isProduction),
    corsOrigins: (env.CORS_ORIGIN || 'http://localhost:3000,http://127.0.0.1:3000')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    sessionDays: Math.max(1, Number(env.SESSION_DAYS || 30)),
    backupKey: env.BACKUP_ENCRYPTION_KEY || DEV_BACKUP_KEY,
    backupDir: env.BACKUP_DIR || './backups',
    backupRetentionDays: Math.max(1, Number(env.BACKUP_RETENTION_DAYS || 30)),
    backupSchedule: (env.BACKUP_SCHEDULE as AppConfig['backupSchedule']) || 'off',
    backupHour: Math.min(23, Math.max(0, Number(env.BACKUP_HOUR || 22))),
    s3: {
      endpoint: env.S3_ENDPOINT || undefined,
      region: env.S3_REGION || 'auto',
      bucket: env.S3_BUCKET || undefined,
      accessKeyId: env.S3_ACCESS_KEY_ID || undefined,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY || undefined,
      forcePathStyle: bool(env.S3_FORCE_PATH_STYLE, true)
    },
    serveStatic: bool(env.SERVE_STATIC, isProduction),
    seedDemoStaff: bool(env.SEED_DEMO_STAFF, !isProduction),
    owner: {
      email: (env.OWNER_EMAIL || 'owner@ojelectronics.ug').toLowerCase(),
      password: env.OWNER_PASSWORD || 'ChangeMe123!',
      name: env.OWNER_NAME || 'OJ Owner'
    },
    manager: {
      email: (env.MANAGER_EMAIL || 'manager@ojelectronics.ug').toLowerCase(),
      password: env.MANAGER_PASSWORD || 'Manager123!'
    },
    attendant: {
      email: (env.ATTENDANT_EMAIL || 'attendant@ojelectronics.ug').toLowerCase(),
      password: env.ATTENDANT_PASSWORD || 'Attendant123!'
    }
  };
}

export function usingDefaultBackupKey(config: AppConfig): boolean {
  return config.backupKey === DEV_BACKUP_KEY;
}
