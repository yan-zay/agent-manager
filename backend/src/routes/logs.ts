import { Router, Request, Response } from 'express';
import { listLogFiles } from '../services/log-stream-service';
import { getAllWorkers } from '../services/worker-service';
import { success, error } from '../utils/result';

export const logsRouter = Router();

logsRouter.get('/files', (_req: Request, res: Response) => {
  try {
    const files = listLogFiles();
    res.json(success(files));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});

logsRouter.get('/workers', (_req: Request, res: Response) => {
  try {
    const workers = getAllWorkers();
    const files = listLogFiles();

    const workerLogs = workers.map(w => {
      const logFile = files.find(f => f.name.startsWith(`${w.workerId}-`));
      return {
        ...w,
        hasLog: !!logFile,
        logFile: logFile || null,
      };
    });

    res.json(success(workerLogs));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json(error(message));
  }
});
