import { spawn, spawnSync, ChildProcess } from 'child_process';
import { PATHS } from './paths';

export interface SpawnOptions {
  scriptPath: string;
  args: string[];
  cwd?: string;
}

export interface SpawnResult {
  process: ChildProcess;
  getOutput: () => string;
  detach: () => void;
}

export function spawnPowershell(options: SpawnOptions): SpawnResult {
  const child = spawn(
    'powershell.exe',
    [
      '-ExecutionPolicy', 'Bypass',
      '-File', options.scriptPath,
      ...options.args,
    ],
    {
      // Don't detach yet — keep pipes alive during startup check
      windowsHide: false,
      cwd: options.cwd || PATHS.aiFactoryRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];

  if (child.stdout) {
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk: string) => {
      stdoutChunks.push(chunk);
      if (stdoutChunks.length > 30) stdoutChunks.shift();
    });
  }
  if (child.stderr) {
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk: string) => {
      stderrChunks.push(chunk);
      if (stderrChunks.length > 30) stderrChunks.shift();
    });
  }

  function getOutput(): string {
    const parts: string[] = [];
    const stdout = stdoutChunks.join('').trim();
    const stderr = stderrChunks.join('').trim();
    if (stdout) {
      const lines = stdout.split('\n');
      parts.push(lines.slice(-8).join('\n'));
    }
    if (stderr) {
      const lines = stderr.split('\n');
      parts.push('[stderr] ' + lines.slice(-8).join('\n'));
    }
    return parts.join('\n').trim();
  }

  function detach() {
    child.unref();
  }

  return { process: child, getOutput, detach };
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
