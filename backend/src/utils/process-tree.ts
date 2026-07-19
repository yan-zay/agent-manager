import { execFileSync, type ChildProcess } from 'child_process'

const isWindows = process.platform === 'win32'

function killUnixProcessTree(rootPid: number, signal: NodeJS.Signals): void {
  const descendants: number[] = []
  try {
    const output = execFileSync('ps', ['-eo', 'pid=,ppid='], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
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
export function terminateProcessTree(proc: ChildProcess): void {
  if (isWindows && proc.pid) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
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
