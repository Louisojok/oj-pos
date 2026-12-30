import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { AppConfig } from './config';
import type { Database } from './db';
import { AppError } from './errors';
import { corsHeaders, rateLimit, securityHeaders } from './middleware';
import { authRoutes } from './routes/auth';
import { backupRoutes } from './routes/backups';
import { reportRoutes } from './routes/reports';
import { syncRoutes } from './routes/sync';
import { userRoutes } from './routes/users';

export function buildApp(db: Database, config: AppConfig): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(securityHeaders(config.isProduction));
  app.use(corsHeaders(config.corsOrigins));
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ ok: true, database: db.dialect, time: new Date().toISOString(), version: '1.0.0' });
    } catch {
      res.status(503).json({ ok: false, database: db.dialect });
    }
  });

  // General API protection. Stricter limits apply to login.
  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      max: 900,
      key: (req) => `${req.ip || req.socket.remoteAddress || 'unknown'}`,
      message: 'Too many requests. Slow down and try again in a moment.'
    })
  );

  app.use('/api/auth', authRoutes(db, config));
  app.use('/api', userRoutes(db));
  app.use('/api/sync', syncRoutes(db, config));
  app.use('/api', reportRoutes(db));
  app.use('/api/backups', backupRoutes(db, config));

  // Unknown API routes always return JSON, never the SPA page.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.', code: 'NOT_FOUND' });
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  if (config.serveStatic && fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(
      express.static(distDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (filePath.endsWith('sw.js') || filePath.endsWith('manifest.webmanifest')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        }
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // 404 for anything else
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found.', code: 'NOT_FOUND' });
  });

  // Central error handler: never leak stack traces, SQL or secrets to clients.
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
    }
    if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'The request or uploaded file is too large.', code: 'PAYLOAD_TOO_LARGE' });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: 'The request body is not valid JSON.', code: 'INVALID_JSON' });
    }
    if (err?.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ error: 'Unexpected file upload field.', code: 'INVALID_UPLOAD' });
    }
    // Translate common PostgreSQL errors without exposing schema details.
    if (err?.code === '23505') return res.status(409).json({ error: 'This record conflicts with an existing record.', code: 'DUPLICATE' });
    if (err?.code === '23503') return res.status(409).json({ error: 'This record is still used by another record.', code: 'IN_USE' });
    if (err?.code === '23514') return res.status(400).json({ error: 'The values violate a business rule.', code: 'CHECK_VIOLATION' });
    console.error(`[http] ${req.method} ${req.originalUrl}:`, err);
    res.status(500).json({ error: 'Something went wrong on the server. No changes were saved for this request.', code: 'INTERNAL_ERROR' });
  });

  return app;
}
