import { execFileSync, type ChildProcess } from 'child_process'
import { buildScrubbedChildEnvironment } from '../services/child-environment-policy.js'

const isWindows = process.platform === 'win32'

function killUnixProcessTree(rootPid: number, signal: NodeJS.Signals): void {
  // Supervised commands are created as process-group leaders on Unix. A negative PID reaches
  // descendants atomically and avoids the enumerate-then-kill race. Older/non-supervised callers
  // fall back to the explicit descendant walk below.
  try {
    process.kill(-rootPid, signal)
    return
  } catch {
    // The child may not be a process-group leader, or it may already have exited.
  }

  const descendants: number[] = []
  try {
    const output = execFileSync('ps', ['-eo', 'pid=,ppid='], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      env: buildScrubbedChildEnvironment()
    })
    const children = new Map<number, number[]>()
    for (const line of output.split(/\r?\n/)) {
      const [pidText, parentText] = line.trim().split(/\s+/)
      const pid = Number(pidText)
      const parent = Number(parentText)
      if (!Number.isInteger(pid) || !Number.isInteger(parent)) continue
      const siblings = children.get(parent) || []
      siblings.push(pid)
      children.set(parent, siblings)
    }
    const collect = (pid: number) => {
      for (const child of children.get(pid) || []) {
        collect(child)
        descendants.push(child)
      }
    }
    collect(rootPid)
  } catch {
    // The tracked process is still terminated below when process enumeration is unavailable.
  }

  for (const pid of [...descendants, rootPid]) {
    try {
      process.kill(pid, signal)
    } catch {
      // Process already exited.
    }
  }
}

/** Terminates a wrapper and all child processes it launched. */
export function terminateProcessTree(
  proc: ChildProcess,
  windowsKillTimeoutMs: number = 5000
): void {
  if (isWindows && proc.pid) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        env: buildScrubbedChildEnvironment(),
        // taskkill itself can stall while the Windows process table is under stress. Never let
        // the synchronous escalation block the supervisor event loop beyond its hard deadline.
        timeout: Math.max(100, windowsKillTimeoutMs),
      })
      return
    } catch {
      // The process may already have exited; fall through to the portable fallback.
    }
  }

  if (!isWindows && proc.pid) {
    const processId = proc.pid
    killUnixProcessTree(processId, 'SIGTERM')
    setTimeout(() => {
      if (proc.exitCode === null) killUnixProcessTree(processId, 'SIGKILL')
    }, 3000).unref()
    return
  }

  try {
    proc.kill('SIGTERM')
  } catch {
    return
  }

  setTimeout(() => {
    if (proc.exitCode === null) {
      try {
        proc.kill('SIGKILL')
      } catch {
        // Process already exited.
      }
    }
  }, 3000).unref()
}

/** Waits for the tracked wrapper to close after requesting full-tree termination. */
export async function terminateProcessTreeAndWait(
  proc: ChildProcess,
  timeoutMs: number = 5000
): Promise<boolean> {
  if (proc.exitCode !== null || proc.signalCode !== null) return true

  return await new Promise<boolean>(resolve => {
    let settled = false
    const finish = (exited: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      proc.off('close', onClose)
      proc.off('exit', onClose)
      resolve(exited)
    }
    const onClose = () => finish(true)
    proc.once('close', onClose)
    proc.once('exit', onClose)
    const timer = setTimeout(() => finish(false), timeoutMs)
    timer.unref()
    terminateProcessTree(proc, timeoutMs)
  })
}
