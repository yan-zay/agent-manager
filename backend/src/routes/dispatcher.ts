// Dispatcher API routes

import { Router } from 'express';
import { success, error } from '../utils/result';
import { HttpError, parsePositiveInt, parseNonNegativeInt } from '../utils/http';
import {
  startDispatcher,
  stopDispatcher,
  pauseDispatcher,
  resumeDispatcher,
  runOnce,
  getDispatcherStatus,
  getDispatcherConfig,
  getRecentEvents,
  getEventsFromDb,
  getEventsByRunId,
  captureQueueSnapshot,
  getRuns,
  getRun,
  getRunCycles,
  getGitHubApiStats,
} from '../services/dispatcher/dispatcher-service';
import { resetStats } from '../services/dispatcher/github-api-monitor';
import type { DispatcherConfig, DispatcherEventLevel, DispatcherEventCategory } from '../services/dispatcher/dispatcher-types';

export const dispatcherRouter = Router();

// GET /api/v1/dispatcher/status
dispatcherRouter.get('/status', (_req, res) => {
  res.json(success(getDispatcherStatus()));
});

// POST /api/v1/dispatcher/start
dispatcherRouter.post('/start', async (req, res, next) => {
  try {
    const { project_id, interval_seconds, dry_run } = req.body as {
      project_id?: string;
      interval_seconds?: number;
      dry_run?: boolean;
    };

    if (!project_id) {
      throw new HttpError(400, 'project_id is required');
    }

    const config: DispatcherConfig = {
      projectId: project_id,
      intervalSeconds: parsePositiveInt(interval_seconds, { name: 'interval_seconds', defaultValue: 30, max: 300 }),
      dryRun: Boolean(dry_run),
      autoStart: false,
      maxDevWorkers: 1,
      maxReviewWorkers: 1,
    };

    // Load project config to get max workers
    try {
      const { loadProjectsConfig } = await import('../config');
      const projects = loadProjectsConfig();
      const project = projects.find(p => p.project_id === project_id);
      if (project) {
        config.maxDevWorkers = project.max_dev_workers || 1;
        config.maxReviewWorkers = project.max_review_workers || 1;
      }
    } catch { /* use defaults */ }

    const started = await startDispatcher(config);
    if (!started) {
      res.status(409).json(error('Dispatcher could not start — check lock status'));
      return;
    }

    res.json(success(getDispatcherStatus()));
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/dispatcher/stop
dispatcherRouter.post('/stop', async (_req, res, next) => {
  try {
    await stopDispatcher();
    res.json(success(getDispatcherStatus()));
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/dispatcher/pause
dispatcherRouter.post('/pause', (_req, res) => {
  pauseDispatcher();
  res.json(success(getDispatcherStatus()));
});

// POST /api/v1/dispatcher/resume
dispatcherRouter.post('/resume', (_req, res) => {
  resumeDispatcher();
  res.json(success(getDispatcherStatus()));
});

// POST /api/v1/dispatcher/run-once
dispatcherRouter.post('/run-once', async (req, res, next) => {
  try {
    const { project_id, dry_run } = req.body as {
      project_id?: string;
      dry_run?: boolean;
    };

    if (!project_id) {
      throw new HttpError(400, 'project_id is required');
    }

    const config: DispatcherConfig = {
      projectId: project_id,
      intervalSeconds: 30,
      dryRun: dry_run !== false, // default to dry-run for safety
      autoStart: false,
      maxDevWorkers: 1,
      maxReviewWorkers: 1,
    };

    try {
      const { loadProjectsConfig } = await import('../config');
      const projects = loadProjectsConfig();
      const project = projects.find(p => p.project_id === project_id);
      if (project) {
        config.maxDevWorkers = project.max_dev_workers || 1;
        config.maxReviewWorkers = project.max_review_workers || 1;
      }
    } catch { /* use defaults */ }

    const result = await runOnce(config);
    res.json(success(result));
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/dispatcher/events
dispatcherRouter.get('/events', async (req, res, next) => {
  try {
    const { project_id, level, category, limit } = req.query;

    const opts = {
      projectId: project_id as string | undefined,
      level: level as DispatcherEventLevel | undefined,
      category: category as DispatcherEventCategory | undefined,
      limit: limit ? parsePositiveInt(limit, { name: 'limit', defaultValue: 100, max: 500 }) : 100,
    };

    // Try DB first, fall back to ring buffer
    let events = await getEventsFromDb(opts);
    if (events.length === 0) {
      events = getRecentEvents(opts);
    }

    res.json(success(events));
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/dispatcher/config
dispatcherRouter.get('/config', (_req, res) => {
  const config = getDispatcherConfig();
  res.json(success(config));
});

// GET /api/v1/dispatcher/queue
dispatcherRouter.get('/queue', async (req, res, next) => {
  try {
    const project_id = (req.query.project_id as string) || 'ZTSB';
    const snapshot = await captureQueueSnapshot(project_id);
    res.json(success(snapshot));
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/dispatcher/runs
dispatcherRouter.get('/runs', async (req, res, next) => {
  try {
    const { project_id, status, limit, offset } = req.query;
    const result = await getRuns(
      project_id as string | undefined,
      limit ? parsePositiveInt(limit, { name: 'limit', defaultValue: 50, max: 200 }) : 50,
      offset != null ? parseNonNegativeInt(offset, { name: 'offset', defaultValue: 0 }) : 0,
      status as string | undefined
    );
    res.json(success(result));
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/dispatcher/runs/:runId
dispatcherRouter.get('/runs/:runId', async (req, res, next) => {
  try {
    const { runId } = req.params;
    const run = await getRun(runId);
    if (!run) {
      throw new HttpError(404, 'Run not found');
    }
    res.json(success(run));
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/dispatcher/runs/:runId/cycles
dispatcherRouter.get('/runs/:runId/cycles', async (req, res, next) => {
  try {
    const { runId } = req.params;
    const run = await getRun(runId);
    if (!run) {
      throw new HttpError(404, 'Run not found');
    }
    const cycles = await getRunCycles(runId);
    res.json(success(cycles));
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/dispatcher/github-stats
dispatcherRouter.get('/github-stats', (_req, res) => {
  res.json(success(getGitHubApiStats()));
});

// POST /api/v1/dispatcher/github-stats/reset
dispatcherRouter.post('/github-stats/reset', (_req, res) => {
  resetStats();
  res.json(success(getGitHubApiStats()));
});

// GET /api/v1/dispatcher/runs/:runId/events
dispatcherRouter.get('/runs/:runId/events', async (req, res, next) => {
  try {
    const { runId } = req.params;
    const run = await getRun(runId);
    if (!run) {
      throw new HttpError(404, 'Run not found');
    }

    const { level, category, limit, offset } = req.query;
    const result = await getEventsByRunId(runId, {
      level: level as DispatcherEventLevel | undefined,
      category: category as DispatcherEventCategory | undefined,
      limit: limit ? parsePositiveInt(limit, { name: 'limit', defaultValue: 50, max: 200 }) : 50,
      offset: offset != null ? parseNonNegativeInt(offset, { name: 'offset', defaultValue: 0 }) : 0,
    });

    res.json(success(result));
  } catch (err) {
    next(err);
  }
});
