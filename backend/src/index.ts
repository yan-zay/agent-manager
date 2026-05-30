import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { loadConfig } from './config';
import { initDb, queryOne } from './db';
import { success, error } from './utils/result';
import { setupWebSocket } from './ws';
import { dashboardRouter } from './routes/dashboard';
import { issuesRouter } from './routes/issues';
import { workersRouter } from './routes/workers';
import { logsRouter } from './routes/logs';
import { projectsRouter } from './routes/projects';
import { requirementsRouter } from './routes/requirements';
import { settingsRouter } from './routes/settings';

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
  app.use('/api/v1/projects', projectsRouter);
  app.use('/api/v1/requirements', requirementsRouter);
  app.use('/api/v1/settings', settingsRouter);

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

  httpServer.listen(config.port, config.host, () => {
    console.log(`AI-Factory Manager listening on http://${config.host}:${config.port}`);
  });
}

main().catch((err) => {
  console.error('Failed to start AI-Factory Manager:', err);
  process.exit(1);
});
