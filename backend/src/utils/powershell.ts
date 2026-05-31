import { spawn, spawnSync, ChildProcess } from 'child_process';
import { PATHS } from './paths';

export interface SpawnOptions {
  scriptPath: string;
  args: string[];
  cwd?: string;
}

export function spawnPowershell(options: SpawnOptions): ChildProcess {
  const child = spawn(
    'powershell.exe',
    [
      '-ExecutionPolicy', 'Bypass',
      '-File', options.scriptPath,
      ...options.args,
    ],
    {
      detached: true,
      windowsHide: false,
      cwd: options.cwd || PATHS.aiFactoryRoot,
      stdio: 'ignore',
    }
  );

  child.unref();
  return child;
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface KillProcessResult {
  success: boolean;
  error?: string;
}

export function killProcess(pid: number): KillProcessResult {
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Process may already be dead
  }

  if (!isProcessAlive(pid)) {
    return { success: true };
  }

  const result = spawnSync(
    'taskkill.exe',
    ['/PID', String(pid), '/T', '/F'],
    { encoding: 'utf-8', windowsHide: true }
  );

  if (!isProcessAlive(pid)) {
    return { success: true };
  }

  const detail = result.stderr?.trim() || result.stdout?.trim() || `taskkill exited with code ${result.status}`;
  return { success: false, error: detail };
}
