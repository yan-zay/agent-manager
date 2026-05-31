import { Router, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { getDefaultProjectId } from '../config';
import { queryOne } from '../db';
import { getProjects } from '../services/config-service';
import { PATHS } from '../utils/paths';
import { success, error } from '../utils/result';
import { getErrorMessage, getErrorStatus } from '../utils/http';

export const settingsRouter = Router();

interface CheckResult {
  key: string;
  label: string;
  ok: boolean;
  value?: string | number | boolean;
  message?: string;
}

function pathCheck(key: string, label: string, targetPath: string, expected: 'file' | 'directory'): CheckResult {
  try {
    const stat = fs.statSync(targetPath);
    const ok = expected === 'file' ? stat.isFile() : stat.isDirectory();
    return {
      key,
      label,
      ok,
      value: targetPath,
      message: ok ? undefined : `Expected ${expected}`,
    };
  } catch (err) {
    return {
      key,
      label,
      ok: false,
      value: targetPath,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

function envCheck(name: string): CheckResult {
  const hasValue = Boolean(process.env[name]);
  return {
    key: name,
    label: name,
    ok: hasValue,
    value: hasValue ? 'set' : 'missing',
  };
}

settingsRouter.get('/status', async (_req, res: Response) => {
  try {
    const cwd = path.resolve(process.cwd());
    const managerRoot = path.basename(cwd).toLowerCase() === 'backend'
      ? path.resolve(cwd, '..')
      : cwd;
    const host = process.env.AI_FACTORY_MANAGER_HOST || 'localhost';
    const port = Number(process.env.AI_FACTORY_MANAGER_PORT || 3001);
    const backendUrl = `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`;
    const defaultProjectId = getDefaultProjectId();
    const checks: CheckResult[] = [
      envCheck('AI_FACTORY_MYSQL_HOST'),
      envCheck('AI_FACTORY_MYSQL_PORT'),
      envCheck('AI_FACTORY_MYSQL_DATABASE'),
      envCheck('AI_FACTORY_MYSQL_USER'),
      envCheck('AI_FACTORY_MYSQL_PASSWORD'),
      {
        key: 'GITHUB_TOKEN',
        label: 'GitHub token',
        ok: Boolean(process.env.GH_TOKEN || process.env.GITHUB_TOKEN),
        value: process.env.GH_TOKEN ? 'GH_TOKEN set' : process.env.GITHUB_TOKEN ? 'GITHUB_TOKEN set' : 'missing',
      },
      pathCheck('managerRoot', 'Manager repository', managerRoot, 'directory'),
      pathCheck('aiFactoryRoot', 'AI-Factory root', PATHS.aiFactoryRoot, 'directory'),
      pathCheck('projectsConfig', 'Projects config', PATHS.projectsConfig, 'file'),
      pathCheck('logsDir', 'Logs directory', PATHS.logsDir, 'directory'),
      pathCheck('workerStatusDir', 'Worker status directory', PATHS.workerStatusDir, 'directory'),
      pathCheck('requirementsDir', 'Requirements directory', PATHS.requirementsDir, 'directory'),
      pathCheck('bRunnerScript', 'B runner script', PATHS.bRunnerScript, 'file'),
      pathCheck('cRunnerScript', 'C runner script', PATHS.cRunnerScript, 'file'),
    ];

    let databaseOk = false;
    let databaseMessage: string | undefined;
    try {
      databaseOk = Boolean(await queryOne<{ ok: number }>('SELECT 1 AS ok'));
    } catch (err) {
      databaseMessage = err instanceof Error ? err.message : String(err);
    }

    checks.push({
      key: 'database',
      label: 'MySQL connection',
      ok: databaseOk,
      value: databaseOk,
      message: databaseMessage,
    });

    let projects: ReturnType<typeof getProjects> = [];
    let projectsMessage: string | undefined;
    try {
      projects = getProjects();
    } catch (err) {
      projectsMessage = err instanceof Error ? err.message : String(err);
    }

    checks.push({
      key: 'projects',
      label: 'Configured projects',
      ok: projects.length > 0,
      value: projects.length,
      message: projectsMessage,
    });

    res.json(success({
      managerRoot,
      aiFactoryRoot: PATHS.aiFactoryRoot,
      host,
      port,
      backendUrl,
      defaultProjectId,
      projects,
      checks,
      ok: checks.every(c => c.ok),
    }));
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)));
  }
});
