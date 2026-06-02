import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { loadConfig } from './config';
import { initDb, queryOne } from './db';
import { success, error } from './utils/result';
import { HttpError, getErrorStatus, getErrorMessage } from './utils/http';
import { setupWebSocket } from './ws';
import { dashboardRouter } from './routes/dashboard';
import { issuesRouter } from './routes/issues';
import { workersRouter } from './routes/workers';
import { logsRouter } from './routes/logs';
import { projectsRouter } from './routes/projects';
import { requirementsRouter } from './routes/requirements';
import { settingsRouter } from './routes/settings';
import { dispatcherRouter } from './routes/dispatcher';
import { projectConfigRouter } from './routes/project-config';
import { alertsRouter } from './routes/alerts';
import { preflightRouter } from './routes/preflight';

async function main() {
  const config = loadConfig();
  initDb(config.mysql);

  const app = express();
  const httpServer = createServer(app);

  app.use(cors({ origin: true }));
  app.use(express.json());

  // WebSocket
  const io = setupWebSocket(httpServer);

  // API routes
  app.use('/api/v1/dashboard', dashboardRouter);
  app.use('/api/v1/issues', issuesRouter);
  app.use('/api/v1/workers', workersRouter);
  app.use('/api/v1/logs', logsRouter);
  // NOTE: projectConfigRouter must be mounted first — its /:projectId/config
  // routes must match before projectsRouter's /:projectId catch-all.
  app.use('/api/v1/projects', projectConfigRouter);
  app.use('/api/v1/projects', projectsRouter);
  app.use('/api/v1/requirements', requirementsRouter);
  app.use('/api/v1/settings', settingsRouter);
  app.use('/api/v1/dispatcher', dispatcherRouter);
  app.use('/api/v1/alerts', alertsRouter);
  app.use('/api/v1/preflight', preflightRouter);

  // Unified error handler — returns JSON envelope instead of Express default HTML
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = getErrorStatus(err);
    const message = getErrorMessage(err);
    res.status(status).json(error(message));
  });

  // Health check
  app.get('/api/health', async (_req, res) => {
    try {
      const dbOk = await queryOne<{ ok: number }>('SELECT 1 AS ok');
      res.json(success({
        status: 'ok',
        database: dbOk ? 'connected' : 'error',
        projects: config.projects.map(p => p.project_id),
      }));
    } catch (err) {
      res.status(500).json(error('Database connection failed'));
    }
  });

  // Auto-start dispatcher if configured
  const autoStart = process.env.AI_FACTORY_MANAGER_DISPATCHER_AUTO_START === 'true';
  if (autoStart) {
    const { startDispatcher } = await import('./services/dispatcher/dispatcher-service');
    const intervalSeconds = parseInt(process.env.AI_FACTORY_MANAGER_DISPATCHER_INTERVAL_SECONDS || '30', 10);
    const dryRun = process.env.AI_FACTORY_MANAGER_DISPATCHER_DRY_RUN === 'true';
    const defaultProject = config.projects[0];
    if (defaultProject) {
      startDispatcher({
        projectId: defaultProject.project_id,
        intervalSeconds,
        dryRun,
        autoStart: true,
        maxDevWorkers: defaultProject.max_dev_workers || 1,
        maxReviewWorkers: defaultProject.max_review_workers || 1,
      }).catch(err => console.error('Auto-start dispatcher failed:', err));
    }
  }

  httpServer.listen(config.port, config.host, () => {
    console.log(`AI-Factory Manager listening on http://${config.host}:${config.port}`);
  });
}

main().catch((err) => {
  console.error('Failed to start AI-Factory Manager:', err);
  process.exit(1);
});
