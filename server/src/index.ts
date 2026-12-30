import 'dotenv/config';
import { buildApp } from './app';
import { startBackupScheduler } from './backups';
import { getConfig, usingDefaultBackupKey } from './config';
import { createDatabase, runMigrations } from './db';
import { seedDatabase } from './seed';

async function main() {
  const config = getConfig();
  if (config.isProduction && usingDefaultBackupKey(config)) {
    console.warn('[security] BACKUP_ENCRYPTION_KEY is not set. Backups are disabled in production until a private key is configured.');
  }
  if (config.isProduction && !config.databaseUrl) {
    console.warn('[deploy] DATABASE_URL is not set. Using embedded PostgreSQL in PGLITE_DIR. On hosts with ephemeral disks, data will be lost on redeploy. Use a managed PostgreSQL URL in production.');
  }

  const db = await createDatabase({
    databaseUrl: config.databaseUrl || undefined,
    pgliteDir: config.pgliteDir,
    pgSsl: config.pgSsl
  });
  const applied = await runMigrations(db);
  if (applied.length) console.log(`[db] applied migrations: ${applied.join(', ')}`);
  const seed = await seedDatabase(db, config);
  if (seed.seeded) console.log(`[db] initial setup complete. Owner: ${config.owner.email}`);

  const app = buildApp(db, config);
  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`OJ Electronics POS API listening on http://0.0.0.0:${config.port} (${config.nodeEnv}, database=${db.dialect})`);
    if (!config.isProduction) console.log('Frontend dev server: http://localhost:3000');
  });

  const stopScheduler = config.nodeEnv === 'test' ? () => undefined : startBackupScheduler(db, config);

  const shutdown = async (signal: string) => {
    console.log(`[server] ${signal} received, shutting down...`);
    stopScheduler();
    server.close(async () => {
      try {
        await db.close();
      } finally {
        process.exit(0);
      }
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[startup] failed:', err);
  process.exit(1);
});
