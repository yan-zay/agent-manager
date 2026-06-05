// Dispatcher API routes

import { Router, Request, Response, NextFunction } from 'express';
import { success, error } from '../utils/result';
import { HttpError, parsePositiveInt, parseNonNegativeInt } from '../utils/http';
import { getDefaultProjectId } from '../config';
import {
  startDispatcher,
  stopDispatcher,
  pauseDispatcher,
  resumeDispatcher,
  runOnce,
  getDispatcherStatus,
  getDispatcherConfig,
  getRecentDispatcherEvents,
  getEventsFromDb,
  getEventsByRunId,
  captureQueueSnapshot,
  getRuns,
  getRun,
  getRunDetail,
  getRunCycles,
  getGitHubApiStats,
} from '../services/dispatcher/dispatcher-service';
import { resetStats } from '../services/dispatcher/github-api-monitor';
import { getEffectiveConfig } from '../services/project-config-service';
import type { DispatcherConfig, DispatcherEventLevel, DispatcherEventCategory } from '../services/dispatcher/dispatcher-types';

const VALID_EVENT_LEVELS: ReadonlySet<string> = new Set(['debug', 'info', 'event', 'warn', 'error']);
const VALID_EVENT_CATEGORIES: ReadonlySet<string> = new Set([
  'lifecycle', 'github-sync', 'label-sync', 'claim-recovery', 'changes-recovery',
  'merge-sync', 'worker-supervisor', 'queue', 'lock', 'error', 'stuck-issue', 'worker-health',
]);

export const dispatcherRouter = Router();

// GET /api/v1/dispatcher/status
dispatcherRouter.get('/status', (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(success(getDispatcherStatus()));
  } catch (err) {
    next(err);
  }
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

    const projectConfig = await getEffectiveConfig(project_id);

    // Safety check: require_manual_start
    if (projectConfig.safety.require_manual_start) {
      // This is a manual start via API, so it's allowed
    }

    // Safety check: allow_real_run
    const effectiveDryRun = dry_run !== undefined ? dry_run : projectConfig.dispatcher.dry_run;
    if (!effectiveDryRun && !projectConfig.safety.allow_real_run) {
      throw new HttpError(403, 'Real runs are disabled by safety config. Set allow_real_run=true or use dry_run.');
    }

    const config: DispatcherConfig = {
      projectId: project_id,
      intervalSeconds: parsePositiveInt(interval_seconds, { name: 'interval_seconds', defaultValue: projectConfig.dispatcher.interval_seconds, max: 3600 }),
      dryRun: effectiveDryRun,
      autoStart: false,
      maxDevWorkers: projectConfig.workers.b_count,
      maxReviewWorkers: projectConfig.workers.c_count,
    };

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
dispatcherRouter.post('/pause', (_req: Request, res: Response, next: NextFunction) => {
  try {
    pauseDispatcher();
    res.json(success(getDispatcherStatus()));
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/dispatcher/resume
dispatcherRouter.post('/resume', (_req: Request, res: Response, next: NextFunction) => {
  try {
    resumeDispatcher();
    res.json(success(getDispatcherStatus()));
  } catch (err) {
    next(err);
  }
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

    const projectConfig = await getEffectiveConfig(project_id);

    // Safety check: allow_real_run
    const effectiveDryRun = dry_run !== undefined ? dry_run : true; // default to dry-run for safety
    if (!effectiveDryRun && !projectConfig.safety.allow_real_run) {
      throw new HttpError(403, 'Real runs are disabled by safety config. Set allow_real_run=true or use dry_run.');
    }

    const config: DispatcherConfig = {
      projectId: project_id,
      intervalSeconds: projectConfig.dispatcher.interval_seconds,
      dryRun: effectiveDryRun,
      autoStart: false,
      maxDevWorkers: projectConfig.workers.b_count,
      maxReviewWorkers: projectConfig.workers.c_count,
    };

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

    if (level && !VALID_EVENT_LEVELS.has(level as string)) {
      throw new HttpError(400, `Invalid level. Allowed: ${[...VALID_EVENT_LEVELS].join(', ')}`);
    }
    if (category && !VALID_EVENT_CATEGORIES.has(category as string)) {
      throw new HttpError(400, `Invalid category. Allowed: ${[...VALID_EVENT_CATEGORIES].join(', ')}`);
    }

    const opts = {
      projectId: project_id as string | undefined,
      level: level as DispatcherEventLevel | undefined,
      category: category as DispatcherEventCategory | undefined,
      limit: limit ? parsePositiveInt(limit, { name: 'limit', defaultValue: 100, max: 500 }) : 100,
    };

    // Try DB first, fall back to ring buffer
    let events = await getEventsFromDb(opts);
    if (events.length === 0) {
      events = getRecentDispatcherEvents(opts);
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
    const project_id = (req.query.project_id as string) || getDefaultProjectId();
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
    const detail = await getRunDetail(runId);
    if (!detail) {
      throw new HttpError(404, 'Run not found');
    }
    res.json(success(detail));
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
    const { limit, offset } = req.query;
    const result = await getRunCycles(
      runId,
      limit ? parsePositiveInt(limit, { name: 'limit', defaultValue: 50, max: 200 }) : 50,
      offset != null ? parseNonNegativeInt(offset, { name: 'offset', defaultValue: 0 }) : 0
    );
    res.json(success(result));
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/dispatcher/github-stats
dispatcherRouter.get('/github-stats', (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(success(getGitHubApiStats()));
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/dispatcher/github-stats/reset
dispatcherRouter.post('/github-stats/reset', (_req: Request, res: Response, next: NextFunction) => {
  try {
    resetStats();
    res.json(success(getGitHubApiStats()));
  } catch (err) {
    next(err);
  }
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
