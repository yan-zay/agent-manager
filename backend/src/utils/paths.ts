import path from 'path';

const AI_FACTORY_ROOT = process.env.AI_FACTORY_ROOT || 'D:/WorkSpace/AI-Factory';

export const PATHS = {
  aiFactoryRoot: AI_FACTORY_ROOT,
  projectsConfig: path.join(AI_FACTORY_ROOT, 'control-plane/configs/projects.yml'),
  logsDir: path.join(AI_FACTORY_ROOT, 'logs'),
  workerStatusDir: path.join(AI_FACTORY_ROOT, 'control-plane/run/workers'),
  workerCounterDir: path.join(AI_FACTORY_ROOT, 'control-plane/run/counters'),
  dispatcherLock: path.join(AI_FACTORY_ROOT, 'control-plane/run/dispatcher.lock'),
  managerWorkersFile: path.join(AI_FACTORY_ROOT, 'control-plane/run/manager-workers.json'),
  requirementsDir: path.join(AI_FACTORY_ROOT, 'control-plane/requests'),
  scriptsDir: path.join(AI_FACTORY_ROOT, 'control-plane/scripts'),
  bRunnerScript: path.join(AI_FACTORY_ROOT, 'control-plane/scripts/ai_factory_B_runner.ps1'),
  cRunnerScript: path.join(AI_FACTORY_ROOT, 'control-plane/scripts/ai_factory_C_runner.ps1'),
} as const;
