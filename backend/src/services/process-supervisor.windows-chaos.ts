import { performance } from 'node:perf_hooks'
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  ProcessSupervisor,
  SupervisedProcessError,
  getProcessContainmentCapability,
  type ProcessTerminationKind,
  globalProcessResourceGovernor
} from './process-supervisor.js'
import { BaseAgentAdapter, type RetryConfig } from './agent/base-adapter.js'
import type { AgentExecuteOptions, AgentResult } from '../types/agent.js'
import {
  registerShutdownSignalHandlers,
  runShutdownWithDeadline
} from './shutdown-sequence.js'

type ChaosMode = 'stop' | 'abort' | 'total_timeout' | 'shutdown'

interface ChaosFailure {
  iteration: number
  mode: ChaosMode
  reason: string
}

interface ChaosReport {
  schemaVersion: 2
  createdAt: string
  platform: NodeJS.Platform
  node: string
  containment: ReturnType<typeof getProcessContainmentCapability>
  iterations: number
  durationMs: number
  modes: Record<ChaosMode, number>
  orphanProcesses: number
  restartsAfterStop: number
  writesAfterStop: number
  gitLateWriteEntries: number
  baseAdapterRetryRestarts: number
  concurrentStartProbe: {
    requested: 20
    admitted: number
    rejected: number
    peakActiveTrees: number
    passed: boolean
  }
  serviceShutdown: {
    gracefulEquivalentPassed: boolean
    hardSignalPassed: boolean
    gracefulLatencyMs: number
    hardSignalLatencyMs: number
  }
  activeSupervisorEntries: number
  globalResources: ReturnType<typeof globalProcessResourceGovernor.snapshot>
  latencyMs: {
    p50: number
    p95: number
    p99: number
    max: number
  }
  failures: ChaosFailure[]
  passed: boolean
}

class RetryStopProbeAdapter extends BaseAgentAdapter {
  readonly role = 'A' as const
  readonly name = 'WindowsChaosRetryStopProbe'
  attempts = 0
  readonly firstAttempt: Promise<void>
  private signalFirstAttempt!: () => void

  constructor(retryConfig: Partial<RetryConfig>) {
    super('retry-stop-probe', undefined, 10_000, retryConfig)
    this.firstAttempt = new Promise((resolveAttempt) => {
      this.signalFirstAttempt = resolveAttempt
    })
  }

  protected async executePrompt(
    _prompt: string,
    _options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    this.attempts++
    this.signalFirstAttempt()
    return { success: false, content: '', error: 'ETIMEDOUT', duration: 0 }
  }
}

function readIntegerOption(name: string, fallback: number): number {
  const index = process.argv.indexOf(name)
  if (index < 0) return fallback
  const parsed = Number(process.argv[index + 1])
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 10000) {
    throw new Error(`${name} must be an integer between 1 and 10000`)
  }
  return parsed
}

function readStringOption(name: string, fallback: string): string {
  const index = process.argv.indexOf(name)
  return index < 0 ? fallback : resolve(process.argv[index + 1])
}

function percentile(
  values: readonly number[],
  percentileValue: number
): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.max(0, Math.ceil(percentileValue * sorted.length) - 1)
  return Number(sorted[index].toFixed(2))
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function readPidLog(file: string): number[] {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => Number(line))
    .filter((pid) => Number.isSafeInteger(pid) && pid > 0)
}

function lineCount(file: string): number {
  return readPidLog(file).length
}

function buildFakeCli(pidLog: string, lateWrite: string): string {
  const grandchildCode = [
    `require('fs').appendFileSync(${JSON.stringify(pidLog)},String(process.pid)+'\\n')`,
    `setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(lateWrite)},'grandchild escaped'),2000)`,
    'setInterval(()=>{},1000)'
  ].join(';')
  const childCode = [
    "const cp=require('child_process')",
    `require('fs').appendFileSync(${JSON.stringify(pidLog)},String(process.pid)+'\\n')`,
    'let count=0',
    `const restart=setInterval(()=>{const nested=cp.spawn(process.execPath,['-e',${JSON.stringify(grandchildCode)}],{detached:true,stdio:'ignore'});nested.unref();require('fs').appendFileSync(${JSON.stringify(pidLog)},String(nested.pid)+'\\n');if(++count===12)clearInterval(restart)},15)`,
    `setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(lateWrite)},'child escaped'),2000)`,
    'setInterval(()=>{},1000)'
  ].join(';')
  return [
    "const cp=require('child_process')",
    `require('fs').appendFileSync(${JSON.stringify(pidLog)},String(process.pid)+'\\n')`,
    `const child=cp.spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{detached:true,stdio:'ignore'})`,
    'child.unref()',
    `require('fs').appendFileSync(${JSON.stringify(pidLog)},String(child.pid)+'\\n')`,
    "console.log('AI_FACTORY_FAKE_CLI_READY')",
    'setInterval(()=>{},1000)'
  ].join(';')
}

async function waitForFile(file: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!existsSync(file)) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${file}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function waitForChildExit(
  child: ChildProcess,
  timeoutMs: number
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve()
  return new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => {
      cleanup()
      rejectExit(
        new Error(`Service fixture ${child.pid || 'unknown'} did not exit`)
      )
    }, timeoutMs)
    const cleanup = () => {
      clearTimeout(timer)
      child.off('exit', onExit)
      child.off('error', onError)
    }
    const onExit = () => {
      cleanup()
      resolveExit()
    }
    const onError = (error: Error) => {
      cleanup()
      rejectExit(error)
    }
    child.once('exit', onExit)
    child.once('error', onError)
  })
}

async function runRetryStopProbe(): Promise<number> {
  const adapter = new RetryStopProbeAdapter({
    maxRetries: 5,
    baseDelayMs: 10_000,
    maxDelayMs: 10_000
  })
  const taskId = 'windows-chaos-retry-stop'
  const execution = adapter.execute('retry stop probe', {
    taskId,
    readOnly: true
  })
  await adapter.firstAttempt
  await adapter.stopByTaskId(taskId)
  const result = await execution
  if (result.success || !/ABORT_ERR/.test(result.error || '')) {
    throw new Error(
      `BaseAdapter retry stop probe did not cancel: ${result.error || 'success'}`
    )
  }
  return Math.max(0, adapter.attempts - 1)
}

async function runConcurrentStartProbe(): Promise<{
  requested: 20
  admitted: number
  rejected: number
  peakActiveTrees: number
  passed: boolean
}> {
  const supervisor = new ProcessSupervisor('WindowsChaosConcurrentStartProbe')
  try {
    const starts = Array.from({ length: 20 }, () =>
      supervisor.run(
        process.execPath,
        ['-e', 'setTimeout(() => process.exit(0), 250)'],
        {
          totalTimeoutMs: 10_000,
          noProgressTimeoutMs: 5_000,
          maxOutputBytes: 64 * 1024,
          terminationGraceMs: 3_000
        }
      )
    )
    const outcomes = await Promise.allSettled(starts)
    const admitted = outcomes.filter(
      (outcome) => outcome.status === 'fulfilled'
    ).length
    const rejected = outcomes.filter(
      (outcome) =>
        outcome.status === 'rejected' &&
        outcome.reason instanceof SupervisedProcessError &&
        outcome.reason.kind === 'global_process_limit'
    ).length
    const snapshot = globalProcessResourceGovernor.snapshot()
    return {
      requested: 20,
      admitted,
      rejected,
      peakActiveTrees: snapshot.activeTrees.peak,
      passed:
        admitted === snapshot.activeTrees.limit &&
        rejected === 20 - snapshot.activeTrees.limit &&
        snapshot.activeTrees.current === 0
    }
  } finally {
    await supervisor.stopAll()
  }
}

async function runServiceFixture(): Promise<void> {
  const pidLog = readStringOption('--pid-log', '')
  const lateWrite = readStringOption('--late-write', '')
  const shutdownMarker = readStringOption('--shutdown-marker', '')
  if (!pidLog || !lateWrite || !shutdownMarker) {
    throw new Error('Service fixture paths are required')
  }

  const supervisor = new ProcessSupervisor('WindowsChaosServiceFixture')
  let shuttingDown = false
  let unregister = () => {}
  const shutdown = async (
    signal: 'SIGTERM' | 'SIGINT' | 'SIGTERM-equivalent'
  ) => {
    if (shuttingDown) return
    shuttingDown = true
    try {
      await runShutdownWithDeadline(10_000, () => supervisor.stopAll())
      writeFileSync(shutdownMarker, signal, 'utf8')
      process.exitCode = 0
    } catch (error) {
      process.stderr.write(
        `${error instanceof Error ? error.stack || error.message : String(error)}\n`
      )
      process.exitCode = 1
    } finally {
      unregister()
      process.exit(process.exitCode || 0)
    }
  }
  unregister = registerShutdownSignalHandlers(shutdown)
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (data) => {
    if (String(data).includes('SHUTDOWN')) void shutdown('SIGTERM-equivalent')
  })

  const execution = supervisor.run(
    process.execPath,
    ['-e', buildFakeCli(pidLog, lateWrite)],
    {
      taskId: 'service-fixture',
      totalTimeoutMs: 60_000,
      noProgressTimeoutMs: 60_000,
      maxOutputBytes: 64 * 1024,
      terminationGraceMs: 3_000,
      onProgress: () => process.stdout.write('AI_FACTORY_SERVICE_READY\n')
    }
  )
  void execution.catch(() => undefined)
  await new Promise<void>(() => {})
}

async function startServiceFixture(
  workspace: string,
  repoPath: string,
  name: string
): Promise<{
  child: ChildProcess
  pidLog: string
  lateWrite: string
  shutdownMarker: string
  stderr: () => string
}> {
  const pidLog = join(workspace, `${name}.service.pids`)
  const lateWrite = join(repoPath, `${name}.service-late-write`)
  const shutdownMarker = join(workspace, `${name}.shutdown-complete`)
  const script = resolve(process.argv[1])
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      script,
      '--service-fixture',
      '--pid-log',
      pidLog,
      '--late-write',
      lateWrite,
      '--shutdown-marker',
      shutdownMarker
    ],
    { cwd: process.cwd(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
  )
  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (chunk) => {
    stdout += String(chunk)
  })
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk)
  })
  const deadline = Date.now() + 15_000
  while (!stdout.includes('AI_FACTORY_SERVICE_READY')) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Service fixture exited before readiness: ${stderr}`)
    }
    if (Date.now() >= deadline)
      throw new Error(`Service fixture readiness timeout: ${stderr}`)
    await new Promise((resolveWait) => setTimeout(resolveWait, 10))
  }
  await waitForFile(pidLog, 2_000)
  return { child, pidLog, lateWrite, shutdownMarker, stderr: () => stderr }
}

async function runServiceShutdownProbes(
  workspace: string,
  repoPath: string
): Promise<{
  gracefulEquivalentPassed: boolean
  hardSignalPassed: boolean
  gracefulLatencyMs: number
  hardSignalLatencyMs: number
  pidLogs: string[]
  lateWrites: string[]
}> {
  const graceful = await startServiceFixture(workspace, repoPath, 'graceful')
  const gracefulStarted = performance.now()
  graceful.child.stdin?.end('SHUTDOWN\n')
  await waitForChildExit(graceful.child, 10_000)
  const gracefulLatencyMs = Number(
    (performance.now() - gracefulStarted).toFixed(2)
  )
  const gracefulPids = readPidLog(graceful.pidLog)
  const gracefulEquivalentPassed =
    existsSync(graceful.shutdownMarker) &&
    gracefulPids.every((pid) => !processExists(pid))

  const hard = await startServiceFixture(workspace, repoPath, 'hard-sigterm')
  const hardStarted = performance.now()
  if (!hard.child.kill('SIGTERM'))
    throw new Error('Failed to deliver hard SIGTERM to service fixture')
  await waitForChildExit(hard.child, 10_000)
  const hardSignalLatencyMs = Number(
    (performance.now() - hardStarted).toFixed(2)
  )
  await new Promise((resolveWait) => setTimeout(resolveWait, 100))
  const hardPids = readPidLog(hard.pidLog)
  const hardSignalPassed = hardPids.every((pid) => !processExists(pid))

  return {
    gracefulEquivalentPassed,
    hardSignalPassed,
    gracefulLatencyMs,
    hardSignalLatencyMs,
    pidLogs: [graceful.pidLog, hard.pidLog],
    lateWrites: [graceful.lateWrite, hard.lateWrite]
  }
}

async function main(): Promise<void> {
  if (process.platform !== 'win32') {
    throw new Error(
      'The native Windows Job Object chaos test must run on win32'
    )
  }

  const iterations = readIntegerOption('--iterations', 100)
  const defaultReport = resolve(
    process.cwd(),
    '..',
    'test-results',
    'windows-containment-chaos.json'
  )
  const reportPath = readStringOption('--report', defaultReport)
  const workspace = mkdtempSync(join(tmpdir(), 'ai-factory-windows-chaos-'))
  const repoPath = join(workspace, 'late-write-repository')
  mkdirSync(repoPath, { recursive: true })
  execFileSync('git', ['init', '--quiet', repoPath], { windowsHide: true })
  const supervisor = new ProcessSupervisor('WindowsContainmentChaos')
  const modes: Record<ChaosMode, number> = {
    stop: 0,
    abort: 0,
    total_timeout: 0,
    shutdown: 0
  }
  const failures: ChaosFailure[] = []
  const latencies: number[] = []
  const lateWriteFiles: string[] = []
  let orphanProcesses = 0
  let restartsAfterStop = 0
  let baseAdapterRetryRestarts = 0
  let concurrentStartProbe = {
    requested: 20 as const,
    admitted: 0,
    rejected: 0,
    peakActiveTrees: 0,
    passed: false
  }
  let serviceShutdown = {
    gracefulEquivalentPassed: false,
    hardSignalPassed: false,
    gracefulLatencyMs: 0,
    hardSignalLatencyMs: 0,
    pidLogs: [] as string[],
    lateWrites: [] as string[]
  }
  const suiteStarted = performance.now()

  try {
    try {
      baseAdapterRetryRestarts = await runRetryStopProbe()
      concurrentStartProbe = await runConcurrentStartProbe()
      serviceShutdown = await runServiceShutdownProbes(workspace, repoPath)
      lateWriteFiles.push(...serviceShutdown.lateWrites)
    } catch (error) {
      failures.push({
        iteration: -1,
        mode: 'shutdown',
        reason: `Service/retry probe failed: ${error instanceof Error ? error.message : String(error)}`
      })
    }
    for (let iteration = 0; iteration < iterations; iteration++) {
      const mode: ChaosMode = (
        ['stop', 'abort', 'total_timeout', 'shutdown'] as const
      )[iteration % 4]
      modes[mode]++
      const taskId = `windows-chaos-${iteration}`
      const pidLog = join(workspace, `${iteration}.pids`)
      const lateWrite = join(repoPath, `${iteration}.late-write`)
      lateWriteFiles.push(lateWrite)
      const controller = new AbortController()
      let signalReady!: () => void
      const ready = new Promise<void>((resolveReady) => {
        signalReady = resolveReady
      })
      const timeoutMs = mode === 'total_timeout' ? 1400 : 10000
      const runStarted = performance.now()
      const execution = supervisor.run(
        process.execPath,
        ['-e', buildFakeCli(pidLog, lateWrite)],
        {
          taskId,
          signal: controller.signal,
          totalTimeoutMs: timeoutMs,
          noProgressTimeoutMs: 5000,
          maxOutputBytes: 64 * 1024,
          terminationGraceMs: 3000,
          onProgress: () => signalReady()
        }
      )
      const outcome = execution.then(
        () => undefined,
        (error) => error
      )

      try {
        await Promise.race([
          ready,
          new Promise<never>((_resolve, reject) =>
            setTimeout(
              () => reject(new Error('Fake CLI readiness timeout')),
              5000
            )
          )
        ])
        await waitForFile(pidLog, 1000)
        let triggerAt: number
        if (mode === 'stop') {
          triggerAt = performance.now()
          await supervisor.stopByTaskId(taskId)
        } else if (mode === 'abort') {
          triggerAt = performance.now()
          controller.abort()
        } else if (mode === 'total_timeout') {
          triggerAt = runStarted + timeoutMs
        } else {
          // Exercises the same stop-all boundary used by SIGINT/SIGTERM/shutdown handling. A
          // process cannot safely self-signal inside the CI test runner without terminating the
          // evidence harness itself.
          triggerAt = performance.now()
          await supervisor.stopAll()
        }

        const error = await outcome
        const expectedKind: ProcessTerminationKind =
          mode === 'total_timeout' ? 'total_timeout' : 'aborted'
        if (
          !(error instanceof SupervisedProcessError) ||
          error.kind !== expectedKind
        ) {
          failures.push({
            iteration,
            mode,
            reason: `Expected ${expectedKind}, received ${error instanceof Error ? error.message : String(error)}`
          })
        }
        latencies.push(Math.max(0, performance.now() - triggerAt))

        const pidsAtStop = [...new Set(readPidLog(pidLog))]
        orphanProcesses += pidsAtStop.filter(processExists).length
        const stoppedLineCount = lineCount(pidLog)
        await new Promise((resolve) => setTimeout(resolve, 100))
        if (lineCount(pidLog) !== stoppedLineCount) restartsAfterStop++
      } catch (error: unknown) {
        failures.push({
          iteration,
          mode,
          reason: error instanceof Error ? error.message : String(error)
        })
        controller.abort()
        await supervisor.stopByTaskId(taskId)
        await outcome
      }
    }

    // The fake descendants schedule their write 2s after launch; the last total-timeout case is
    // stopped at 1.4s, so 1.2s observes any survivor without adding a wait to every iteration.
    await new Promise((resolve) => setTimeout(resolve, 1200))
    const writesAfterStop = lateWriteFiles.filter(existsSync).length
    const gitLateWriteEntries = String(
      execFileSync(
        'git',
        ['-C', repoPath, 'status', '--porcelain=v1', '--untracked-files=all'],
        {
          encoding: 'utf8',
          windowsHide: true
        }
      )
    )
      .split(/\r?\n/)
      .filter(Boolean).length
    const activeSupervisorEntries = supervisor.activeCount()
    const durationMs = Number((performance.now() - suiteStarted).toFixed(2))
    const report: ChaosReport = {
      schemaVersion: 2,
      createdAt: new Date().toISOString(),
      platform: process.platform,
      node: process.version,
      containment: getProcessContainmentCapability(),
      iterations,
      durationMs,
      modes,
      orphanProcesses,
      restartsAfterStop,
      writesAfterStop,
      gitLateWriteEntries,
      baseAdapterRetryRestarts,
      concurrentStartProbe,
      serviceShutdown: {
        gracefulEquivalentPassed: serviceShutdown.gracefulEquivalentPassed,
        hardSignalPassed: serviceShutdown.hardSignalPassed,
        gracefulLatencyMs: serviceShutdown.gracefulLatencyMs,
        hardSignalLatencyMs: serviceShutdown.hardSignalLatencyMs
      },
      activeSupervisorEntries,
      globalResources: globalProcessResourceGovernor.snapshot(),
      latencyMs: {
        p50: percentile(latencies, 0.5),
        p95: percentile(latencies, 0.95),
        p99: percentile(latencies, 0.99),
        max: Number(Math.max(0, ...latencies).toFixed(2))
      },
      failures: failures.slice(0, 50),
      passed:
        failures.length === 0 &&
        orphanProcesses === 0 &&
        restartsAfterStop === 0 &&
        writesAfterStop === 0 &&
        gitLateWriteEntries === 0 &&
        baseAdapterRetryRestarts === 0 &&
        concurrentStartProbe.passed &&
        serviceShutdown.gracefulEquivalentPassed &&
        serviceShutdown.hardSignalPassed &&
        activeSupervisorEntries === 0 &&
        percentile(latencies, 0.95) <= 5000 &&
        percentile(latencies, 0.99) <= 10000
    }
    mkdirSync(dirname(reportPath), { recursive: true })
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    process.stdout.write(
      `${JSON.stringify({ ...report, reportPath }, null, 2)}\n`
    )
    if (!report.passed) process.exitCode = 1
  } finally {
    await supervisor.stopAll()
    rmSync(workspace, { recursive: true, force: true })
  }
}

const entrypoint = process.argv.includes('--service-fixture')
  ? runServiceFixture
  : main
void entrypoint().catch((error) => {
  appendFileSync(
    2,
    `${error instanceof Error ? error.stack || error.message : String(error)}\n`
  )
  process.exitCode = 1
})
