import {
  execFile,
  spawn,
  type ChildProcess,
  type SpawnOptions
} from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { terminateProcessTreeAndWait } from '../utils/process-tree.js'
import {
  getWindowsJobRunnerInvocation,
  WINDOWS_JOB_READY_PREFIX
} from './windows-native-boundaries.js'
import { recordOperationalEvent } from './observability/operational-events.js'
import { buildScrubbedChildEnvironment } from './child-environment-policy.js'

const execFileAsync = promisify(execFile)

export type ProcessTerminationKind =
  | 'aborted'
  | 'total_timeout'
  | 'no_progress_timeout'
  | 'output_limit'
  | 'rss_limit'
  | 'rss_monitor_error'
  | 'process_count_limit'
  | 'global_process_limit'
  | 'global_rss_limit'
  | 'spawn_error'
  | 'exit_error'

export interface ProcessContainmentCapability {
  platform: NodeJS.Platform
  strategy:
    'windows-native-job-object' | 'unix-process-group' | 'portable-child-only'
  jobObject: boolean
  atomicDescendantContainment: boolean
  nativeProcessCountLimit: boolean
  nativeMemoryLimit: boolean
}

export function getProcessContainmentCapability(
  platform: NodeJS.Platform = process.platform
): ProcessContainmentCapability {
  if (platform === 'win32') {
    return {
      platform,
      strategy: 'windows-native-job-object',
      jobObject: true,
      // The target is created suspended, assigned to a non-breakaway KILL_ON_JOB_CLOSE Job Object,
      // and only then resumed. taskkill remains only an escalation for the trusted runner.
      atomicDescendantContainment: true,
      nativeProcessCountLimit: true,
      nativeMemoryLimit: true
    }
  }
  if (platform === 'linux' || platform === 'darwin') {
    return {
      platform,
      strategy: 'unix-process-group',
      jobObject: false,
      atomicDescendantContainment: true,
      nativeProcessCountLimit: false,
      nativeMemoryLimit: false
    }
  }
  return {
    platform,
    strategy: 'portable-child-only',
    jobObject: false,
    atomicDescendantContainment: false,
    nativeProcessCountLimit: false,
    nativeMemoryLimit: false
  }
}

export interface SupervisedCommandOptions {
  cwd?: string
  /** Explicit trusted overlay; the manager environment is never accepted wholesale. */
  envOverlay?: NodeJS.ProcessEnv
  /** Additional non-sensitive variables inherited by exact name from the manager process. */
  allowedEnvNames?: readonly string[]
  /** Provider-owned credentials/configuration inherited by exact name. Keep empty for verification. */
  allowedSensitiveEnvNames?: readonly string[]
  windowsHide?: boolean
  taskId?: string
  signal?: AbortSignal
  totalTimeoutMs: number
  noProgressTimeoutMs?: number
  maxOutputBytes: number
  maxRssBytes?: number
  maxProcessCount?: number
  rssPollIntervalMs?: number
  terminationGraceMs?: number
  onProgress?: (stream: 'stdout' | 'stderr', chunkBytes: number) => void
  onRssSample?: (rssBytes: number) => void
}

export interface ProcessTreeUsage {
  rssBytes: number
  processCount: number
}

export interface GlobalProcessResourceLimits {
  maxActiveTrees: number
  maxProcessCount: number
  maxAggregateRssBytes: number
  maxProcessCountPerTree: number
  pollIntervalMs: number
}

export interface GlobalProcessResourceSnapshot {
  activeTrees: { current: number; limit: number; peak: number }
  processCount: { current: number; limit: number; peak: number }
  aggregateRssBytes: { current: number; limit: number; peak: number }
  perTree: { processCountLimit: number; memoryLimitBytes: number }
  enforcement: {
    windows: 'native-job-object-and-sampling'
    unix: 'process-group-and-fail-closed-sampling'
  }
  admittedStarts: number
  rejectedStarts: number
  processCountTerminations: number
  perTreeRssTerminations: number
  aggregateRssTerminations: number
  monitoringFailures: number
}

interface GlobalProcessEntry {
  processCount: number
  rssBytes: number
}

/**
 * Process-wide accounting shared by every ProcessSupervisor instance. The synchronous reservation
 * makes concurrent starts bounded before any child is spawned; sampled descendants and RSS are
 * then charged to one aggregate fail-closed ceiling.
 */
export class GlobalProcessResourceGovernor {
  private entries = new Map<string, GlobalProcessEntry>()
  private limits: GlobalProcessResourceLimits
  private counters = {
    admittedStarts: 0,
    rejectedStarts: 0,
    processCountTerminations: 0,
    perTreeRssTerminations: 0,
    aggregateRssTerminations: 0,
    monitoringFailures: 0,
    peakTrees: 0,
    peakProcesses: 0,
    peakRssBytes: 0
  }

  constructor(limits: GlobalProcessResourceLimits) {
    this.limits = { ...limits }
  }

  configure(limits: GlobalProcessResourceLimits): void {
    if (this.entries.size !== 0) {
      if (
        this.limits.maxActiveTrees === limits.maxActiveTrees &&
        this.limits.maxProcessCount === limits.maxProcessCount &&
        this.limits.maxAggregateRssBytes === limits.maxAggregateRssBytes &&
        this.limits.maxProcessCountPerTree === limits.maxProcessCountPerTree &&
        this.limits.pollIntervalMs === limits.pollIntervalMs
      ) {
        return
      }
      throw new Error(
        'Global process resource limits cannot change while processes are active'
      )
    }
    this.limits = { ...limits }
    this.counters = {
      admittedStarts: 0,
      rejectedStarts: 0,
      processCountTerminations: 0,
      perTreeRssTerminations: 0,
      aggregateRssTerminations: 0,
      monitoringFailures: 0,
      peakTrees: 0,
      peakProcesses: 0,
      peakRssBytes: 0
    }
  }

  getLimits(): GlobalProcessResourceLimits {
    return { ...this.limits }
  }

  reserve(id: string): void {
    if (
      this.entries.size >= this.limits.maxActiveTrees ||
      this.totalProcessCount() + 1 > this.limits.maxProcessCount
    ) {
      this.counters.rejectedStarts++
      throw new SupervisedProcessError(
        `GLOBAL_PROCESS_LIMIT: active process-tree capacity is exhausted (${this.entries.size}/${this.limits.maxActiveTrees} trees, ${this.totalProcessCount()}/${this.limits.maxProcessCount} processes)`,
        'global_process_limit',
        '',
        ''
      )
    }
    this.entries.set(id, { processCount: 1, rssBytes: 0 })
    this.counters.admittedStarts++
    this.observePeaks()
  }

  observe(
    id: string,
    usage: ProcessTreeUsage
  ):
    | 'process_count_limit'
    | 'global_process_limit'
    | 'global_rss_limit'
    | undefined {
    const entry = this.entries.get(id)
    if (!entry) return undefined
    entry.processCount = usage.processCount
    entry.rssBytes = usage.rssBytes
    this.observePeaks()
    if (usage.processCount > this.limits.maxProcessCountPerTree) {
      this.counters.processCountTerminations++
      return 'process_count_limit'
    }
    if (this.totalProcessCount() > this.limits.maxProcessCount) {
      this.counters.processCountTerminations++
      return 'global_process_limit'
    }
    if (this.totalRssBytes() > this.limits.maxAggregateRssBytes) {
      this.counters.aggregateRssTerminations++
      return 'global_rss_limit'
    }
    return undefined
  }

  recordMonitoringFailure(): void {
    this.counters.monitoringFailures++
  }

  recordProcessCountTermination(): void {
    this.counters.processCountTerminations++
  }

  recordPerTreeRssTermination(): void {
    this.counters.perTreeRssTerminations++
  }

  release(id: string): void {
    this.entries.delete(id)
  }

  snapshot(): GlobalProcessResourceSnapshot {
    return {
      activeTrees: {
        current: this.entries.size,
        limit: this.limits.maxActiveTrees,
        peak: this.counters.peakTrees
      },
      processCount: {
        current: this.totalProcessCount(),
        limit: this.limits.maxProcessCount,
        peak: this.counters.peakProcesses
      },
      aggregateRssBytes: {
        current: this.totalRssBytes(),
        limit: this.limits.maxAggregateRssBytes,
        peak: this.counters.peakRssBytes
      },
      perTree: {
        processCountLimit: Math.min(
          this.limits.maxProcessCountPerTree,
          Math.max(
            1,
            Math.floor(this.limits.maxProcessCount / this.limits.maxActiveTrees)
          )
        ),
        memoryLimitBytes: Math.max(
          1,
          Math.floor(
            this.limits.maxAggregateRssBytes / this.limits.maxActiveTrees
          )
        )
      },
      enforcement: {
        windows: 'native-job-object-and-sampling',
        unix: 'process-group-and-fail-closed-sampling'
      },
      admittedStarts: this.counters.admittedStarts,
      rejectedStarts: this.counters.rejectedStarts,
      processCountTerminations: this.counters.processCountTerminations,
      perTreeRssTerminations: this.counters.perTreeRssTerminations,
      aggregateRssTerminations: this.counters.aggregateRssTerminations,
      monitoringFailures: this.counters.monitoringFailures
    }
  }

  private totalProcessCount(): number {
    let total = 0
    for (const entry of this.entries.values()) total += entry.processCount
    return total
  }

  private totalRssBytes(): number {
    let total = 0
    for (const entry of this.entries.values()) total += entry.rssBytes
    return total
  }

  private observePeaks(): void {
    this.counters.peakTrees = Math.max(
      this.counters.peakTrees,
      this.entries.size
    )
    this.counters.peakProcesses = Math.max(
      this.counters.peakProcesses,
      this.totalProcessCount()
    )
    this.counters.peakRssBytes = Math.max(
      this.counters.peakRssBytes,
      this.totalRssBytes()
    )
  }
}

const GIB = 1024 * 1024 * 1024
export const globalProcessResourceGovernor = new GlobalProcessResourceGovernor({
  maxActiveTrees: 4,
  maxProcessCount: 128,
  maxAggregateRssBytes: 16 * GIB,
  maxProcessCountPerTree: 32,
  pollIntervalMs: 1_000
})

export function configureGlobalProcessResourceLimits(
  limits: GlobalProcessResourceLimits
): void {
  globalProcessResourceGovernor.configure(limits)
}

export interface SupervisedCommandResult {
  stdout: string
  stderr: string
  duration: number
  exitCode: number
  observedOutputBytes: number
  peakRssBytes: number
}

export class SupervisedProcessError extends Error {
  constructor(
    message: string,
    public readonly kind: ProcessTerminationKind,
    public readonly stdout: string,
    public readonly stderr: string,
    public readonly exitCode?: number | null,
    public readonly observedOutputBytes: number = 0,
    public readonly peakRssBytes: number = 0
  ) {
    super(message)
    this.name = 'SupervisedProcessError'
  }
}

export async function sampleProcessTreeUsage(
  pid: number,
  signal?: AbortSignal
): Promise<ProcessTreeUsage> {
  if (!Number.isInteger(pid) || pid <= 0)
    throw new Error('Cannot sample RSS without a valid pid')
  if (process.platform === 'win32') {
    const script = [
      `$root=${pid}`,
      '$processes=Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId',
      '$ids=New-Object System.Collections.Generic.HashSet[int]',
      '[void]$ids.Add($root)',
      'do { $changed=$false; foreach($p in $processes) { if($ids.Contains([int]$p.ParentProcessId) -and $ids.Add([int]$p.ProcessId)) { $changed=$true } } } while($changed)',
      '$sum=0; foreach($targetId in $ids) { $p=Get-Process -Id $targetId -ErrorAction SilentlyContinue; if($p) { $sum += [int64]$p.WorkingSet64 } }',
      '[Console]::Write(([string]$sum) + "," + ([string]$ids.Count))'
    ].join('; ')
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        windowsHide: true,
        timeout: 10_000,
        maxBuffer: 1024 * 1024,
        env: buildScrubbedChildEnvironment(),
        signal
      }
    )
    const [rssRaw, countRaw] = String(stdout).trim().split(',')
    const rssBytes = Number(rssRaw)
    const processCount = Number(countRaw)
    if (!Number.isFinite(rssBytes) || rssBytes < 0)
      throw new Error('Invalid Windows RSS sample')
    if (!Number.isSafeInteger(processCount) || processCount < 1) {
      throw new Error('Invalid Windows process-count sample')
    }
    return { rssBytes, processCount }
  }

  const { stdout } = await execFileAsync(
    'ps',
    ['-e', '-o', 'pid=,ppid=,rss='],
    {
      windowsHide: true,
      timeout: 10_000,
      maxBuffer: 8 * 1024 * 1024,
      env: buildScrubbedChildEnvironment(),
      signal
    }
  )
  const rows = String(stdout)
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter((parts) => parts.length === 3 && parts.every(Number.isFinite))
  const children = new Map<number, number[]>()
  const rss = new Map<number, number>()
  for (const [processId, parentId, rssKiB] of rows) {
    rss.set(processId, rssKiB * 1024)
    const descendants = children.get(parentId) || []
    descendants.push(processId)
    children.set(parentId, descendants)
  }
  const pending = [pid]
  const visited = new Set<number>()
  let total = 0
  while (pending.length > 0) {
    const current = pending.pop()
    if (current === undefined) continue
    if (visited.has(current)) continue
    visited.add(current)
    total += rss.get(current) || 0
    pending.push(...(children.get(current) || []))
  }
  return { rssBytes: total, processCount: visited.size }
}

export async function sampleProcessTreeRssBytes(pid: number): Promise<number> {
  return (await sampleProcessTreeUsage(pid)).rssBytes
}

interface ActiveProcess {
  id: string
  taskId?: string
  process: ChildProcess
  cancel: (kind: ProcessTerminationKind, message: string) => void
  done: Promise<void>
}

function waitForProcessExit(
  process: ChildProcess,
  timeoutMs: number
): Promise<boolean> {
  if (process.exitCode !== null || process.signalCode !== null)
    return Promise.resolve(true)
  return new Promise((resolve) => {
    let settled = false
    const finish = (exited: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      process.off('exit', onExit)
      process.off('close', onExit)
      resolve(exited)
    }
    const onExit = () => finish(true)
    process.once('exit', onExit)
    process.once('close', onExit)
    const timer = setTimeout(() => finish(false), timeoutMs)
    timer.unref()
  })
}

async function stopWindowsJobRunnerAndWait(
  process: ChildProcess,
  timeoutMs: number
): Promise<boolean> {
  if (process.exitCode !== null || process.signalCode !== null) return true
  try {
    // The trusted runner responds by terminating the Job Object and waiting for ActiveProcesses=0.
    process.stdin?.end('STOP\n')
  } catch {
    // Escalation below closes the runner's last Job Object handle, which is also fail-safe.
  }
  if (await waitForProcessExit(process, timeoutMs)) return true
  // This kills the trusted runner, not an enumerated untrusted process tree. KILL_ON_JOB_CLOSE then
  // applies to every target descendant atomically, including detached descendants.
  return await terminateProcessTreeAndWait(process, timeoutMs)
}

function appendBounded(
  chunks: Buffer[],
  chunk: Buffer,
  retainedBytes: number,
  maximumBytes: number
): number {
  const remaining = Math.max(0, maximumBytes - retainedBytes)
  if (remaining > 0) chunks.push(chunk.subarray(0, remaining))
  return retainedBytes + Math.min(chunk.length, remaining)
}

/**
 * Owns all spawned command lifecycles. Output is consumed incrementally, progress refreshes an
 * independent idle deadline, and stop waits for wrapper exit up to a hard per-process deadline.
 */
export class ProcessSupervisor {
  private active = new Map<string, ActiveProcess>()

  constructor(
    private readonly label: string = 'ProcessSupervisor',
    private readonly rssSampler?: (pid: number) => Promise<number>,
    private readonly usageSampler: (
      pid: number,
      signal?: AbortSignal
    ) => Promise<ProcessTreeUsage> = sampleProcessTreeUsage
  ) {}

  capability(): ProcessContainmentCapability {
    return getProcessContainmentCapability()
  }

  activeCount(taskId?: string): number {
    if (!taskId) return this.active.size
    return [...this.active.values()].filter((entry) => entry.taskId === taskId)
      .length
  }

  async run(
    command: string,
    args: readonly string[],
    options: SupervisedCommandOptions
  ): Promise<SupervisedCommandResult> {
    if (options.signal?.aborted) {
      throw new SupervisedProcessError(
        'ABORT_ERR: process start cancelled',
        'aborted',
        '',
        '',
        undefined,
        0,
        0
      )
    }

    const startedAt = Date.now()
    const id = randomUUID()
    globalProcessResourceGovernor.reserve(id)
    const nativeWindowsContainment = process.platform === 'win32'
    const terminationGraceMs = options.terminationGraceMs ?? 5000
    const globalLimits = globalProcessResourceGovernor.getLimits()
    const effectiveProcessCountLimit = Math.min(
      options.maxProcessCount ?? globalLimits.maxProcessCountPerTree,
      globalLimits.maxProcessCountPerTree,
      Math.max(
        1,
        Math.floor(globalLimits.maxProcessCount / globalLimits.maxActiveTrees)
      )
    )
    const effectiveMemoryLimit = Math.min(
      options.maxRssBytes ?? globalLimits.maxAggregateRssBytes,
      Math.max(
        1,
        Math.floor(
          globalLimits.maxAggregateRssBytes / globalLimits.maxActiveTrees
        )
      )
    )
    const windowsInvocation = nativeWindowsContainment
      ? getWindowsJobRunnerInvocation(
          command,
          args,
          options.windowsHide ?? true,
          terminationGraceMs,
          effectiveProcessCountLimit,
          effectiveMemoryLimit
        )
      : undefined
    const childEnvironment = buildScrubbedChildEnvironment({
      allowedNames: options.allowedEnvNames,
      allowedSensitiveNames: options.allowedSensitiveEnvNames,
      overlay: options.envOverlay
    })
    const spawnOptions: SpawnOptions = {
      cwd: options.cwd,
      env: windowsInvocation
        ? {
            ...childEnvironment,
            AI_FACTORY_WINDOWS_JOB_RUNNER: windowsInvocation.runnerScript
          }
        : childEnvironment,
      windowsHide: options.windowsHide ?? true,
      shell: false,
      // On Unix this creates a dedicated process group. Windows uses a trusted native runner that
      // creates the actual target suspended and assigns it to a Job Object before resuming it.
      detached: process.platform !== 'win32',
      stdio: nativeWindowsContainment
        ? ['pipe', 'pipe', 'pipe']
        : ['ignore', 'pipe', 'pipe']
    }
    let child: ChildProcess
    try {
      child = spawn(
        windowsInvocation?.command ?? command,
        windowsInvocation?.args ?? [...args],
        spawnOptions
      )
    } catch (error) {
      globalProcessResourceGovernor.release(id)
      throw error
    }
    child.stdin?.on('error', () => {
      // EPIPE can race a fast target exit; close/exit remains the authoritative lifecycle signal.
    })
    if (windowsInvocation)
      child.stdin?.write(`${windowsInvocation.specification}\n`)
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let retainedOutputBytes = 0
    let observedOutputBytes = 0
    let peakRssBytes = 0
    let rssSamplePid: number | undefined = nativeWindowsContainment
      ? undefined
      : child.pid
    let settled = false
    let containmentReady = !nativeWindowsContainment
    let windowsProtocolBuffer = Buffer.alloc(0)
    let termination:
      | {
          kind: ProcessTerminationKind
          message: string
          exitCode?: number | null
        }
      | undefined
    let totalTimer: NodeJS.Timeout | undefined
    let noProgressTimer: NodeJS.Timeout | undefined
    let forceSettleTimer: NodeJS.Timeout | undefined
    let rssTimer: NodeJS.Timeout | undefined
    let rssSampleActive = false
    const rssSampleController = new AbortController()
    let resolveDone!: () => void
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve
    })

    const output = () => ({
      stdout: Buffer.concat(stdoutChunks).toString('utf8'),
      stderr: Buffer.concat(stderrChunks).toString('utf8')
    })

    return await new Promise<SupervisedCommandResult>((resolve, reject) => {
      const cleanup = () => {
        if (totalTimer) clearTimeout(totalTimer)
        if (noProgressTimer) clearTimeout(noProgressTimer)
        if (forceSettleTimer) clearTimeout(forceSettleTimer)
        if (rssTimer) clearInterval(rssTimer)
        rssSampleController.abort()
        if (options.signal) options.signal.removeEventListener('abort', onAbort)
        this.active.delete(id)
        globalProcessResourceGovernor.release(id)
        resolveDone()
      }

      const finish = (exitCode: number | null) => {
        if (settled) return
        if (nativeWindowsContainment && !containmentReady) {
          if (windowsProtocolBuffer.length > 0) {
            observedOutputBytes += windowsProtocolBuffer.length
            retainedOutputBytes = appendBounded(
              stderrChunks,
              windowsProtocolBuffer,
              retainedOutputBytes,
              options.maxOutputBytes
            )
            windowsProtocolBuffer = Buffer.alloc(0)
          }
          if (!termination) {
            termination = {
              kind: 'spawn_error',
              message:
                'Windows Job Object containment was not established; the target was not admitted',
              exitCode
            }
          }
        }
        settled = true
        cleanup()
        const captured = output()
        if (termination) {
          if (
            termination.message.includes('PROCESS_CONTAINMENT_FAILURE') ||
            termination.message.includes('containment was not established')
          ) {
            void recordOperationalEvent({
              level: 'error',
              eventType: 'process.containment_failure',
              taskId: options.taskId,
              phase: this.label,
              outcome: 'failure',
              durationMs: Date.now() - startedAt,
              error: new Error(termination.message),
              errorCode: 'PROCESS_CONTAINMENT_FAILURE',
              attributes: { terminationKind: termination.kind }
            })
          }
          reject(
            new SupervisedProcessError(
              termination.message,
              termination.kind,
              captured.stdout,
              captured.stderr,
              termination.exitCode ?? exitCode,
              observedOutputBytes,
              peakRssBytes
            )
          )
          return
        }
        if (exitCode !== 0) {
          reject(
            new SupervisedProcessError(
              `Command exited with code ${String(exitCode)}`,
              'exit_error',
              captured.stdout,
              captured.stderr,
              exitCode,
              observedOutputBytes,
              peakRssBytes
            )
          )
          return
        }
        resolve({
          ...captured,
          duration: Date.now() - startedAt,
          exitCode: 0,
          observedOutputBytes,
          peakRssBytes
        })
      }

      // Stop timeout admission as soon as the wrapper has exited. `close` waits for stdio handles
      // and can lag behind `exit`, especially when descendants inherited those handles.
      child.once('exit', () => {
        if (totalTimer) clearTimeout(totalTimer)
        if (noProgressTimer) clearTimeout(noProgressTimer)
        // A timeout callback may already be queued in the same turn. A clean exit is authoritative.
        if (
          child.exitCode === 0 &&
          (termination?.kind === 'no_progress_timeout' ||
            termination?.kind === 'total_timeout')
        ) {
          termination = undefined
        }
      })

      const requestTermination = (
        kind: ProcessTerminationKind,
        message: string
      ) => {
        if (termination || settled) return
        // Timer callbacks can already be queued when the process exits. A successful wrapper exit
        // wins over an idle/total timeout even if stdio `close` has not fired yet.
        if (
          (kind === 'no_progress_timeout' || kind === 'total_timeout') &&
          child.exitCode === 0
        ) {
          finish(child.exitCode)
          return
        }
        termination = { kind, message, exitCode: child.exitCode }
        const stop = nativeWindowsContainment
          ? stopWindowsJobRunnerAndWait(child, terminationGraceMs)
          : terminateProcessTreeAndWait(child, terminationGraceMs)
        void stop.then((exited) => {
          if (exited) finish(child.exitCode)
        })
        // A failed OS termination must not be reported as a successful stop. It is surfaced as a
        // containment failure at the hard deadline; normal shutdown has its own process deadline.
        forceSettleTimer = setTimeout(
          () => {
            if (child.exitCode === null && child.signalCode === null) {
              termination = {
                kind: 'spawn_error',
                message: `PROCESS_CONTAINMENT_FAILURE: unable to confirm process exit after ${nativeWindowsContainment ? terminationGraceMs * 2 : terminationGraceMs}ms`,
                exitCode: child.exitCode
              }
            }
            finish(child.exitCode)
          },
          (nativeWindowsContainment
            ? terminationGraceMs * 2
            : terminationGraceMs) + 250
        )
        forceSettleTimer.unref()
      }

      const armNoProgressTimer = () => {
        if (!options.noProgressTimeoutMs) return
        if (!containmentReady) return
        if (child.exitCode !== null || child.signalCode !== null) return
        if (noProgressTimer) clearTimeout(noProgressTimer)
        noProgressTimer = setTimeout(() => {
          requestTermination(
            'no_progress_timeout',
            `NO_PROGRESS_TIMEOUT after ${options.noProgressTimeoutMs}ms without output`
          )
        }, options.noProgressTimeoutMs)
        noProgressTimer.unref()
      }

      const sampleRss = async () => {
        if (rssSampleActive || settled || rssSamplePid === undefined) return
        if (child.exitCode !== null || child.signalCode !== null) return
        rssSampleActive = true
        try {
          const usage = this.rssSampler
            ? { rssBytes: await this.rssSampler(rssSamplePid), processCount: 1 }
            : await this.usageSampler(rssSamplePid, rssSampleController.signal)
          peakRssBytes = Math.max(peakRssBytes, usage.rssBytes)
          options.onRssSample?.(usage.rssBytes)
          if (usage.rssBytes > effectiveMemoryLimit) {
            globalProcessResourceGovernor.recordPerTreeRssTermination()
            requestTermination(
              'rss_limit',
              `RSS_LIMIT exceeded ${effectiveMemoryLimit} bytes (observed ${usage.rssBytes})`
            )
            return
          }
          if (usage.processCount > effectiveProcessCountLimit) {
            globalProcessResourceGovernor.recordProcessCountTermination()
            requestTermination(
              'process_count_limit',
              `PROCESS_COUNT_LIMIT exceeded ${effectiveProcessCountLimit} processes (observed ${usage.processCount})`
            )
            return
          }
          const globalViolation = globalProcessResourceGovernor.observe(
            id,
            usage
          )
          if (globalViolation === 'process_count_limit') {
            requestTermination(
              globalViolation,
              `PROCESS_COUNT_LIMIT exceeded ${globalLimits.maxProcessCountPerTree} processes`
            )
          } else if (globalViolation === 'global_process_limit') {
            requestTermination(
              globalViolation,
              `GLOBAL_PROCESS_LIMIT exceeded ${globalLimits.maxProcessCount} processes`
            )
          } else if (globalViolation === 'global_rss_limit') {
            requestTermination(
              globalViolation,
              `GLOBAL_RSS_LIMIT exceeded ${globalLimits.maxAggregateRssBytes} bytes`
            )
          }
        } catch (error) {
          if (rssSampleController.signal.aborted || settled) return
          if (child.exitCode === null && child.signalCode === null) {
            globalProcessResourceGovernor.recordMonitoringFailure()
            requestTermination(
              'rss_monitor_error',
              `RSS_MONITOR_ERROR: ${error instanceof Error ? error.message : String(error)}`
            )
          }
        } finally {
          rssSampleActive = false
        }
      }

      const consume = (stream: 'stdout' | 'stderr', raw: Buffer | string) => {
        if (settled) return
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
        observedOutputBytes += chunk.length
        if (stream === 'stdout') {
          retainedOutputBytes = appendBounded(
            stdoutChunks,
            chunk,
            retainedOutputBytes,
            options.maxOutputBytes
          )
        } else {
          retainedOutputBytes = appendBounded(
            stderrChunks,
            chunk,
            retainedOutputBytes,
            options.maxOutputBytes
          )
        }
        options.onProgress?.(stream, chunk.length)
        armNoProgressTimer()
        if (observedOutputBytes > options.maxOutputBytes) {
          requestTermination(
            'output_limit',
            `OUTPUT_LIMIT exceeded ${options.maxOutputBytes} bytes`
          )
        }
      }

      const onAbort = () =>
        requestTermination('aborted', 'ABORT_ERR: process execution cancelled')
      child.stdout?.on('data', (chunk) => consume('stdout', chunk))
      child.stderr?.on('data', (raw: Buffer | string) => {
        if (!nativeWindowsContainment || containmentReady) {
          consume('stderr', raw)
          return
        }
        const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
        windowsProtocolBuffer = Buffer.concat([windowsProtocolBuffer, chunk])
        const newline = windowsProtocolBuffer.indexOf(0x0a)
        if (newline < 0) {
          if (windowsProtocolBuffer.length > 64 * 1024) {
            consume('stderr', windowsProtocolBuffer)
            windowsProtocolBuffer = Buffer.alloc(0)
          }
          return
        }
        const line = windowsProtocolBuffer
          .subarray(0, newline)
          .toString('utf8')
          .trim()
        const remainder = windowsProtocolBuffer.subarray(newline + 1)
        windowsProtocolBuffer = Buffer.alloc(0)
        const targetPid = line.startsWith(WINDOWS_JOB_READY_PREFIX)
          ? Number(line.slice(WINDOWS_JOB_READY_PREFIX.length))
          : Number.NaN
        if (!Number.isSafeInteger(targetPid) || targetPid <= 0) {
          consume(
            'stderr',
            Buffer.concat([Buffer.from(`${line}\n`), remainder])
          )
          return
        }
        containmentReady = true
        rssSamplePid = targetPid
        armNoProgressTimer()
        void sampleRss()
        if (remainder.length > 0) consume('stderr', remainder)
      })
      child.once('error', (error) => {
        termination = {
          kind: 'spawn_error',
          message: error.message,
          exitCode: child.exitCode
        }
        finish(child.exitCode)
      })
      child.once('close', (exitCode) => finish(exitCode))

      const active: ActiveProcess = {
        id,
        taskId: options.taskId,
        process: child,
        cancel: requestTermination,
        done
      }
      this.active.set(id, active)
      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true })
        // Abort can race the synchronous spawn/admission window before the listener is installed.
        if (options.signal.aborted) onAbort()
      }
      totalTimer = setTimeout(() => {
        requestTermination(
          'total_timeout',
          `TOTAL_TIMEOUT after ${options.totalTimeoutMs}ms`
        )
      }, options.totalTimeoutMs)
      totalTimer.unref()
      armNoProgressTimer()
      if (rssSamplePid !== undefined) void sampleRss()
      rssTimer = setInterval(
        () => void sampleRss(),
        options.rssPollIntervalMs ?? globalLimits.pollIntervalMs
      )
      rssTimer.unref()
    })
  }

  async stopByTaskId(taskId: string): Promise<void> {
    await this.stopEntries(
      [...this.active.values()].filter((entry) => entry.taskId === taskId),
      `task ${taskId} stopped`
    )
  }

  async stopAll(): Promise<void> {
    await this.stopEntries([...this.active.values()], `${this.label} shutdown`)
  }

  private async stopEntries(
    entries: ActiveProcess[],
    reason: string
  ): Promise<void> {
    for (const entry of entries) entry.cancel('aborted', `ABORT_ERR: ${reason}`)
    await Promise.all(entries.map((entry) => entry.done))
  }
}
