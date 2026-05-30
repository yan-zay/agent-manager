import { Router, Request, Response } from 'express';
import { getProjects, getProject } from '../services/config-service';
import { success, error } from '../utils/result';

export const projectsRouter = Router();

projectsRouter.get('/', (_req: Request, res: Response) => {
  try {
    const projects = getProjects();
    res.json(success(projects));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});

projectsRouter.get('/:projectId', (req: Request, res: Response) => {
  try {
    const project = getProject(req.params.projectId as string);
    if (!project) {
      res.status(404).json(error(`Project '${req.params.projectId}' not found`));
      return;
    }
    res.json(success(project));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});
