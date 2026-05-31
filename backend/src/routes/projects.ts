import { Router, Request, Response } from 'express';
import { getProjects, getProject } from '../services/config-service';
import { success, error } from '../utils/result';
import { getErrorMessage, getErrorStatus } from '../utils/http';

export const projectsRouter = Router();

projectsRouter.get('/', (_req: Request, res: Response) => {
  try {
    const projects = getProjects();
    res.json(success(projects));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});

projectsRouter.get('/:projectId', (req: Request, res: Response) => {
  try {
    const projectId = req.params.projectId as string;
    const project = getProject(projectId);
    if (!project) {
      res.status(404).json(error(`Project '${projectId}' not found`));
      return;
    }
    res.json(success(project));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});
