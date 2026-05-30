import { spawn, ChildProcess } from 'child_process';

export interface SpawnOptions {
  scriptPath: string;
  args: string[];
  cwd?: string;
}

export function spawnPowershell(options: SpawnOptions): ChildProcess {
  const child = spawn(
    'powershell.exe',
    [
      '-NoExit',
      '-ExecutionPolicy', 'Bypass',
      '-File', options.scriptPath,
      ...options.args,
    ],
    {
      detached: true,
      windowsHide: false,
      cwd: options.cwd || 'D:/WorkSpace/AI-Factory',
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

export function killProcess(pid: number): boolean {
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Process may already be dead
  }

  setTimeout(() => {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already dead
    }
  }, 5000);

  return true;
}
