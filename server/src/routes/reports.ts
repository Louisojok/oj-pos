import { Router } from 'express';
import { REPORT_ACCESS, REPORT_TITLES, getDashboard, getReport } from '../reports';
import { authMiddleware, hasPerm, requirePerm } from '../auth';
import type { Database } from '../db';
import { AppError } from '../errors';

export function reportRoutes(db: Database): Router {
  const router = Router();
  router.use(authMiddleware(db));

  router.get('/dashboard', requirePerm('dashboard.view'), async (req, res, next) => {
    try {
      const data = await getDashboard(db, req.user!, req.query.from as string | undefined, req.query.to as string | undefined);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/reports/:type', requirePerm('reports.view', 'audit.view'), async (req, res, next) => {
    try {
      const type = String(req.params.type);
      if (!REPORT_TITLES[type]) throw new AppError(404, 'REPORT_NOT_FOUND', 'Unknown report type.');
      const needed = REPORT_ACCESS[type];
      if (type === 'audit_trail' && (req.user!.role_key !== 'owner' || !hasPerm(req.user!, 'audit.view'))) {
        throw new AppError(403, 'FORBIDDEN', 'Only the business owner can view the audit trail.');
      }
      if (needed !== 'audit.view' && !hasPerm(req.user!, needed)) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this report.');
      }
      const data = await getReport(db, req.user!, type, req.query.from as string | undefined, req.query.to as string | undefined);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
