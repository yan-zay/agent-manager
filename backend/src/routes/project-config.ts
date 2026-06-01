import { Router } from 'express';
import { success } from '../utils/result';
import { HttpError } from '../utils/http';
import {
  getDefaultConfig,
  getProjectConfig,
  getEffectiveConfig,
  validateProjectConfig,
  updateProjectConfig,
  resetProjectConfig,
} from '../services/project-config-service';
import type { ProjectConfig } from '../services/project-config-service';

export const projectConfigRouter = Router();

// GET /api/v1/projects/:projectId/config
projectConfigRouter.get('/:projectId/config', async (req, res, next) => {
  try {
    const { projectId } = req.params;
    const saved = await getProjectConfig(projectId);
    const config = saved || getDefaultConfig();
    res.json(success(config));
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/projects/:projectId/config/effective
projectConfigRouter.get('/:projectId/config/effective', async (req, res, next) => {
  try {
    const { projectId } = req.params;
    const config = await getEffectiveConfig(projectId);
    res.json(success(config));
  } catch (err) {
    next(err);
  }
});

// PUT /api/v1/projects/:projectId/config
projectConfigRouter.put('/:projectId/config', async (req, res, next) => {
  try {
    const { projectId } = req.params;
    const config = req.body as unknown;

    const validation = validateProjectConfig(config);
    if (!validation.valid) {
      throw new HttpError(400, `Validation failed: ${validation.errors.join('; ')}`);
    }

    await updateProjectConfig(projectId, config as ProjectConfig);
    const saved = await getProjectConfig(projectId);
    res.json(success(saved));
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/projects/:projectId/config/validate
projectConfigRouter.post('/:projectId/config/validate', (req, res) => {
  const config = req.body as unknown;
  const validation = validateProjectConfig(config);
  res.json(success(validation));
});

// POST /api/v1/projects/:projectId/config/reset
projectConfigRouter.post('/:projectId/config/reset', async (req, res, next) => {
  try {
    const { projectId } = req.params;
    await resetProjectConfig(projectId);
    res.json(success(getDefaultConfig()));
  } catch (err) {
    next(err);
  }
});
