/**
 * Agent 适配器基类
 *
 * 提供通用的 CLI 调用、结果解析和重试功能
 * 支持跨平台（Windows、macOS、Linux）
 */

import { randomUUID } from 'crypto'
import { existsSync, readFileSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type {
  AgentAdapter,
  AgentExecuteOptions,
  AgentResult
} from '../../types/agent.js'
import { isDbInitialized } from '../../db.js'
import { countCharacters, getContentLimits } from '../content-limit-service.js'
import {
  beginAgentInvocation,
  createAgentQueueEntry,
  finishAgentInvocation,
  transitionAgentQueueEntry
} from '../agent-invocation-service.js'
import {
  ProcessSupervisor,
  SupervisedProcessError,
  type SupervisedCommandResult
} from '../process-supervisor.js'
import {
  agentConcurrencyGovernor,
  getRuntimeResourceLimits
} from '../resource-governor.js'
import {
  completeTaskBudgetAttempt,
  initializeTaskResourceBudget,
  prepareTaskBudgetAttempt,
  TaskBudgetExceededError
} from '../task-resource-budget-service.js'
import { writePrivateTextFile } from '../temp-prompt-files.js'
import { writeStructuredLog } from '../observability/structured-logger.js'

const PROVIDER_ALLOWED_SENSITIVE_ENVIRONMENT: Readonly<
  Record<string, readonly string[]>
> = {
  codex: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
  'claude-code': ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'],
  codewhale: ['DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL']
}

interface AgentCommandEnvironmentPolicy {
  /** Provider credentials are denied unless this command is a real model invocation. */
  needsProviderCredentials?: boolean
}

// 平台检测
const isWindows = process.platform === 'win32'

// ============================================================
// 重试配置
// ============================================================

export interface RetryConfig {
  maxRetries: number
  baseDelayMs: number
  maxDelayMs: number
  retryableErrors: string[]
}

const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxRetries: 2,
  baseDelayMs: 1000,
  maxDelayMs: 10000,
  retryableErrors: [
    'ETIMEDOUT',
    'ECONNRESET',
    'ECONNREFUSED',
    'socket hang up',
    'timeout',
    'TIMEOUT',
    'network error',
    'EPIPE'
  ]
}

// ============================================================
// 基础适配器
// ============================================================

import type { AgentRole } from '../../types/session.js'

// ... (inside class)
export abstract class BaseAgentAdapter implements AgentAdapter {
  abstract readonly role: AgentRole
  abstract readonly name: string
  readonly provider: NonNullable<AgentAdapter['provider']> = 'claude-code'

  readonly cliPath: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly serviceTier?: string
  protected defaultTimeout: number
  protected retryConfig: RetryConfig

  private readonly processSupervisor = new ProcessSupervisor(
    'AgentProcessSupervisor'
  )
  private readonly taskAbortControllers = new Map<string, AbortController>()
  private readonly stoppedTaskIds = new Set<string>()
  private stopped = false

  private logRuntimeEvent(
    eventType: string,
    options: AgentExecuteOptions | undefined,
    input: {
      level?: 'info' | 'warn' | 'error'
      outcome?: string
      durationMs?: number
      error?: unknown
      attributes?: Record<string, unknown>
    } = {}
  ): void {
    writeStructuredLog({
      ...input,
      eventType,
      requestId: options?.invocation?.requestId,
      taskId: options?.taskId,
      runId: options?.invocation?.runId,
      invocationId: options?.runtimeCorrelation?.invocationId,
      provider: this.provider,
      model: this.model,
      phase: options?.invocation?.phase,
      attributes: { role: this.role, ...input.attributes }
    })
  }

  private getOutputBufferBytes(options?: AgentExecuteOptions): number {
    const role =
      this.role === 'A' || this.role === 'B' || this.role === 'C'
        ? this.role
        : 'A'
    const configuredChars = getContentLimits().agents[role].outputChars
    return Math.min(
      getRuntimeResourceLimits().agentOutputBytes,
      options?.resourceBudget?.maxOutputBytes ?? Number.MAX_SAFE_INTEGER,
      Math.max(64 * 1024, configuredChars * 4)
    )
  }

  constructor(
    cliPath: string,
    model?: string,
    defaultTimeout: number = 300000,
    retryConfig?: Partial<RetryConfig>
  ) {
    this.cliPath = cliPath
    this.model = model
    this.defaultTimeout = defaultTimeout
    this.retryConfig = { ...DEFAULT_RETRY_CONFIG, ...retryConfig }
  }

  /**
   * 停止所有活跃的子进程
   */
  async stop(): Promise<void> {
    this.stopped = true
    for (const controller of this.taskAbortControllers.values())
      controller.abort()
    await this.processSupervisor.stopAll()
    this.taskAbortControllers.clear()
  }

  /**
   * 停止指定任务的子进程
   */
  async stopByTaskId(taskId: string): Promise<void> {
    this.stoppedTaskIds.add(taskId)
    this.taskAbortControllers.get(taskId)?.abort()
    await this.processSupervisor.stopByTaskId(taskId)
  }

  clearTaskCancellation(taskId: string): void {
    this.stoppedTaskIds.delete(taskId)
    this.taskAbortControllers.delete(taskId)
  }

  private getTaskAbortController(taskId: string): AbortController {
    let controller = this.taskAbortControllers.get(taskId)
    if (!controller) {
      controller = new AbortController()
      this.taskAbortControllers.set(taskId, controller)
    }
    return controller
  }

  private getExecutionSignal(
    options?: AgentExecuteOptions
  ): AbortSignal | undefined {
    if (!options?.taskId) return options?.signal
    if (this.stoppedTaskIds.has(options.taskId)) return AbortSignal.abort()
    const taskSignal = this.getTaskAbortController(options.taskId).signal
    if (!options.signal) return taskSignal
    return AbortSignal.any([taskSignal, options.signal])
  }

  private runTrackedCommand(
    command: string,
    args: string[],
    options: {
      cwd?: string
      envOverlay?: NodeJS.ProcessEnv
      needsProviderCredentials?: boolean
      windowsHide?: boolean
      encoding?: BufferEncoding
    },
    timeout: number,
    executionOptions?: AgentExecuteOptions
  ): Promise<SupervisedCommandResult> {
    return this.processSupervisor.run(command, args, {
      cwd: options.cwd,
      envOverlay: options.envOverlay,
      allowedSensitiveEnvNames:
        options.needsProviderCredentials === true
          ? (PROVIDER_ALLOWED_SENSITIVE_ENVIRONMENT[this.provider] ?? [])
          : [],
      windowsHide: options.windowsHide,
      taskId: executionOptions?.taskId,
      signal: this.getExecutionSignal(executionOptions),
      totalTimeoutMs: timeout,
      noProgressTimeoutMs:
        executionOptions?.noProgressTimeout ??
        Math.min(getRuntimeResourceLimits().agentNoProgressTimeoutMs, timeout),
      maxOutputBytes: this.getOutputBufferBytes(executionOptions),
      maxRssBytes: executionOptions?.resourceBudget?.maxProcessRssBytes,
      rssPollIntervalMs: executionOptions?.resourceBudget?.rssPollIntervalMs
    })
  }

  private getCommandFailure(error: unknown): {
    content: string
    error: string
    resourceUsage?: AgentResult['resourceUsage']
  } {
    const err = error instanceof Error ? error : new Error(String(error))
    const processError = err as Error & {
      code?: string | number
      stdout?: string | Buffer
      stderr?: string | Buffer
    }
    const content = processError.stdout
      ? String(processError.stdout).trim()
      : ''
    const stderr = processError.stderr ? String(processError.stderr).trim() : ''
    const message = err.message.trim()
    let details: string
    if (err instanceof SupervisedProcessError && err.kind === 'total_timeout') {
      details = message.replace(/^TOTAL_TIMEOUT/i, 'ETIMEDOUT')
    } else if (
      err instanceof SupervisedProcessError &&
      err.kind === 'no_progress_timeout'
    ) {
      details = message
    } else if (
      err instanceof SupervisedProcessError &&
      err.kind === 'output_limit'
    ) {
      details = message
    } else if (
      err instanceof SupervisedProcessError &&
      (err.kind === 'rss_limit' ||
        err.kind === 'rss_monitor_error' ||
        err.kind === 'process_count_limit' ||
        err.kind === 'global_process_limit' ||
        err.kind === 'global_rss_limit')
    ) {
      details = message
    } else if (
      err instanceof SupervisedProcessError &&
      err.kind === 'aborted'
    ) {
      details = message
    } else if (/^ETIMEDOUT\b/i.test(message)) {
      details = message
    } else if (stderr) {
      // execFile embeds the complete command in Error.message. Returning stderr alone keeps
      // actionable CLI diagnostics without exposing prompts, temp paths, or shell scripts.
      details = stderr
    } else if (processError.code === 'ENOENT') {
      details = `Command not found: ${this.cliPath}`
    } else if (processError.code !== undefined) {
      details = `Command exited with code ${String(processError.code)}`
    } else {
      details = message
    }
    return {
      content,
      error: details || 'Command failed',
      ...(err instanceof SupervisedProcessError
        ? {
            resourceUsage: {
              observedOutputBytes: err.observedOutputBytes,
              peakProcessRssBytes: err.peakRssBytes
            }
          }
        : {})
    }
  }

  /** Production health probes remain bounded at five seconds. Tests may override only this
   * accessor to absorb parallel native-runner startup without changing the shipped timeout. */
  protected getVersionProbeTimeoutMs(): number {
    return 5000
  }

  /**
   * 检查 Agent 是否可用
   */
  async isAvailable(): Promise<boolean> {
    const timeout = this.getVersionProbeTimeoutMs()
    try {
      if (isWindows) {
        const result = await this.executeWindowsPowerShell(
          `& ${this.powerShellQuote(this.cliPath)} --version`,
          { timeout }
        )
        return result.success
      }
      await this.runTrackedCommand(
        this.cliPath,
        ['--version'],
        { windowsHide: true },
        timeout
      )
      return true
    } catch {
      return false
    }
  }

  /**
   * 执行 CLI 命令（跟踪子进程以支持取消）
   */
  protected async executeCli(
    args: string[],
    options?: AgentExecuteOptions,
    commandPolicy: AgentCommandEnvironmentPolicy = {}
  ): Promise<AgentResult> {
    const startTime = Date.now()
    const timeout = options?.timeout || this.defaultTimeout

    try {
      this.logRuntimeEvent('agent.process_started', options, {
        outcome: 'running',
        attributes: { runtime: 'cli' }
      })

      const result = await this.runTrackedCommand(
        this.cliPath,
        args,
        {
          cwd: options?.workingDirectory,
          needsProviderCredentials:
            commandPolicy.needsProviderCredentials === true,
          windowsHide: true,
          encoding: 'utf8'
        },
        timeout,
        options
      )

      const duration = Date.now() - startTime

      if (result.stderr) {
        this.logRuntimeEvent('agent.process_stderr', options, {
          level: 'warn',
          error: new Error(result.stderr),
          attributes: { stderrBytes: Buffer.byteLength(result.stderr, 'utf8') }
        })
      }

      return {
        success: true,
        content: result.stdout.trim(),
        duration,
        resourceUsage: {
          observedOutputBytes: result.observedOutputBytes,
          peakProcessRssBytes: result.peakRssBytes
        }
      }
    } catch (error: unknown) {
      const duration = Date.now() - startTime
      const failure = this.getCommandFailure(error)
      this.logRuntimeEvent('agent.process_failed', options, {
        level: 'error',
        outcome: 'failure',
        durationMs: duration,
        error: new Error(failure.error)
      })

      return {
        success: false,
        content: failure.content,
        error: failure.error,
        duration,
        resourceUsage: failure.resourceUsage
      }
    }
  }

  /**
   * 跨平台脚本执行
   *
   * Windows: 使用 powershell.exe
   * macOS/Linux: 使用 bash
   */
  protected async executePowerShell(
    script: string,
    options?: AgentExecuteOptions,
    commandPolicy: AgentCommandEnvironmentPolicy = {}
  ): Promise<AgentResult> {
    if (isWindows) {
      return this.executeWindowsPowerShell(script, options, commandPolicy)
    } else {
      return this.executeUnixShell(script, options, commandPolicy)
    }
  }

  /**
   * Windows PowerShell 执行（跟踪子进程以支持取消）
   */
  private async executeWindowsPowerShell(
    script: string,
    options?: AgentExecuteOptions,
    commandPolicy: AgentCommandEnvironmentPolicy = {}
  ): Promise<AgentResult> {
    const startTime = Date.now()
    const timeout = options?.timeout || this.defaultTimeout
    const encodingPrelude = [
      '$ErrorActionPreference = "Stop"',
      '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new()',
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()',
      '$OutputEncoding = [System.Text.UTF8Encoding]::new()'
    ].join('; ')
    const exitCodeCheck =
      'if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }'

    try {
      this.logRuntimeEvent('agent.process_started', options, {
        outcome: 'running',
        attributes: { runtime: 'powershell' }
      })

      const result = await this.runTrackedCommand(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `${encodingPrelude}\n${script}\n${exitCodeCheck}`
        ],
        {
          cwd: options?.workingDirectory,
          needsProviderCredentials:
            commandPolicy.needsProviderCredentials === true,
          windowsHide: true,
          encoding: 'utf8'
        },
        timeout,
        options
      )

      const duration = Date.now() - startTime

      if (result.stderr) {
        this.logRuntimeEvent('agent.process_stderr', options, {
          level: 'warn',
          error: new Error(String(result.stderr)),
          attributes: {
            stderrBytes: Buffer.byteLength(String(result.stderr), 'utf8')
          }
        })
      }

      return {
        success: true,
        content: String(result.stdout).trim(),
        duration,
        resourceUsage: {
          observedOutputBytes: result.observedOutputBytes,
          peakProcessRssBytes: result.peakRssBytes
        }
      }
    } catch (error: unknown) {
      const duration = Date.now() - startTime
      const failure = this.getCommandFailure(error)

      this.logRuntimeEvent('agent.process_failed', options, {
        level: 'error',
        outcome: 'failure',
        durationMs: duration,
        error: new Error(failure.error)
      })

      return {
        success: false,
        content: failure.content,
        error: failure.error,
        duration,
        resourceUsage: failure.resourceUsage
      }
    }
  }

  /**
   * Unix Shell 执行（macOS/Linux，跟踪子进程以支持取消）
   */
  private async executeUnixShell(
    script: string,
    options?: AgentExecuteOptions,
    commandPolicy: AgentCommandEnvironmentPolicy = {}
  ): Promise<AgentResult> {
    const startTime = Date.now()
    const timeout = options?.timeout || this.defaultTimeout

    try {
      this.logRuntimeEvent('agent.process_started', options, {
        outcome: 'running',
        attributes: { runtime: 'bash' }
      })

      // 将 PowerShell 风格的脚本转换为 bash 风格
      const bashScript = this.convertToBashScript(script)

      const result = await this.runTrackedCommand(
        '/bin/bash',
        ['-c', bashScript],
        {
          cwd: options?.workingDirectory,
          needsProviderCredentials:
            commandPolicy.needsProviderCredentials === true,
          encoding: 'utf8',
          envOverlay: {
            LANG: 'en_US.UTF-8',
            LC_ALL: 'en_US.UTF-8'
          }
        },
        timeout,
        options
      )

      const duration = Date.now() - startTime

      if (result.stderr) {
        this.logRuntimeEvent('agent.process_stderr', options, {
          level: 'warn',
          error: new Error(String(result.stderr)),
          attributes: {
            stderrBytes: Buffer.byteLength(String(result.stderr), 'utf8')
          }
        })
      }

      return {
        success: true,
        content: String(result.stdout).trim(),
        duration,
        resourceUsage: {
          observedOutputBytes: result.observedOutputBytes,
          peakProcessRssBytes: result.peakRssBytes
        }
      }
    } catch (error: unknown) {
      const duration = Date.now() - startTime
      const failure = this.getCommandFailure(error)

      this.logRuntimeEvent('agent.process_failed', options, {
        level: 'error',
        outcome: 'failure',
        durationMs: duration,
        error: new Error(failure.error)
      })

      return {
        success: false,
        content: failure.content,
        error: failure.error,
        duration,
        resourceUsage: failure.resourceUsage
      }
    }
  }

  /**
   * 将 PowerShell 风格脚本转换为 bash 风格
   *
   * 主要处理：
   * - Get-Content → cat
   * - Set-Location → cd
   * - 单引号路径 → 双引号
   * - 移除 PowerShell 特有语法
   */
  private convertToBashScript(psScript: string): string {
    let bash = psScript

    // 替换 Get-Content 为 cat
    bash = bash.replace(
      /\$prompt\s*=\s*Get-Content\s+-LiteralPath\s+'([^']+)'\s+-Raw\s+-Encoding\s+UTF8/gi,
      'prompt=$(cat "$1")'
    )

    // 替换 Set-Location 为 cd
    bash = bash.replace(/Set-Location\s+-LiteralPath\s+'([^']+)'/gi, 'cd "$1"')

    // 替换 PowerShell 管道调用为 bash 管道
    // $prompt | & 'claude' ... → echo "$prompt" | claude ...
    bash = bash.replace(
      /\$\w+\s*\|\s*&\s*'([^']+)'\s+(.+)/g,
      'echo "$prompt" | "$1" $2'
    )

    // 替换 PowerShell 变量引用
    bash = bash.replace(/\$(\w+)\s*\|\s*&/g, 'echo "$$1" |')

    // 移除 PowerShell 特有的引号转义
    bash = bash.replace(/''/g, "'")

    return bash
  }

  protected createTempPath(prefix: string): string {
    return join(tmpdir(), `${prefix}-${randomUUID()}.txt`)
  }

  protected writeTempFile(prefix: string, content: string): string {
    const file = this.createTempPath(prefix)
    writePrivateTextFile(file, content)
    return file
  }

  protected readTextFileIfExists(file: string): string | null {
    if (!existsSync(file)) return null
    return readFileSync(file, 'utf-8')
  }

  protected cleanupFiles(...files: string[]): void {
    for (const file of files) {
      try {
        unlinkSync(file)
      } catch {
        /* ignore cleanup errors */
      }
    }
  }

  protected powerShellQuote(value: string): string {
    return `'${value.replace(/'/g, "''")}'`
  }

  protected unixShellQuote(value: string): string {
    return `'${value.replace(/'/g, `'"'"'`)}'`
  }

  /**
   * 判断错误是否可重试
   */
  protected isRetryableError(error: unknown): boolean {
    const msg =
      error instanceof Error
        ? error.message
        : typeof error === 'object' && error !== null && 'message' in error
          ? String((error as { message: unknown }).message)
          : String(error || '')
    return this.retryConfig.retryableErrors.some((pattern) =>
      msg.toLowerCase().includes(pattern.toLowerCase())
    )
  }

  /**
   * 计算重试延迟（指数退避）
   */
  protected getRetryDelay(attempt: number): number {
    const delay = this.retryConfig.baseDelayMs * Math.pow(2, attempt)
    return Math.min(delay, this.retryConfig.maxDelayMs)
  }

  /**
   * 带重试的执行包装器
   */
  protected async withRetry(
    operation: () => Promise<AgentResult>,
    context: string = 'operation',
    signal?: AbortSignal,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    let lastResult: AgentResult | null = null
    let cumulativeInputTokens = 0
    let cumulativeOutputTokens = 0
    let usageObserved = false
    let cumulativeOutputBytes = 0
    let peakProcessRssBytes = 0
    let resourceUsageObserved = false
    let cumulativeDuration = 0

    const accumulate = (result: AgentResult): AgentResult => {
      cumulativeDuration += Math.max(0, result.duration || 0)
      if (result.usage) {
        usageObserved = true
        cumulativeInputTokens += Math.max(0, result.usage.inputTokens || 0)
        cumulativeOutputTokens += Math.max(0, result.usage.outputTokens || 0)
      }
      if (result.resourceUsage) {
        resourceUsageObserved = true
        cumulativeOutputBytes += Math.max(
          0,
          result.resourceUsage.observedOutputBytes || 0
        )
        peakProcessRssBytes = Math.max(
          peakProcessRssBytes,
          Math.max(0, result.resourceUsage.peakProcessRssBytes || 0)
        )
      }
      return {
        ...result,
        duration: cumulativeDuration,
        ...(usageObserved
          ? {
              usage: {
                inputTokens: cumulativeInputTokens,
                outputTokens: cumulativeOutputTokens
              }
            }
          : {}),
        ...(resourceUsageObserved
          ? {
              resourceUsage: {
                observedOutputBytes: cumulativeOutputBytes,
                peakProcessRssBytes
              }
            }
          : {})
      }
    }

    for (let attempt = 0; attempt <= this.retryConfig.maxRetries; attempt++) {
      if (signal?.aborted || this.stopped) return this.cancelledResult()
      try {
        const result = accumulate(await operation())

        // 成功或不可重试的失败直接返回
        if (result.success || !this.isRetryableError(result.error)) {
          return result
        }

        lastResult = result

        // 还有重试机会
        if (attempt < this.retryConfig.maxRetries) {
          const delay = this.getRetryDelay(attempt)
          this.logRuntimeEvent('agent.retry_scheduled', options, {
            level: 'warn',
            outcome: 'retrying',
            error: result.error,
            attributes: {
              operation: context,
              attempt: attempt + 1,
              maximumAttempts: this.retryConfig.maxRetries + 1,
              delayMs: delay
            }
          })
          if (!(await this.waitForRetry(delay, signal)))
            return accumulate(this.cancelledResult())
        }
      } catch (error: unknown) {
        // 未预期的异常
        const err = error instanceof Error ? error : new Error(String(error))
        if (
          attempt < this.retryConfig.maxRetries &&
          this.isRetryableError(err)
        ) {
          const delay = this.getRetryDelay(attempt)
          this.logRuntimeEvent('agent.retry_scheduled', options, {
            level: 'warn',
            outcome: 'retrying',
            error: err,
            attributes: {
              operation: context,
              attempt: attempt + 1,
              maximumAttempts: this.retryConfig.maxRetries + 1,
              delayMs: delay
            }
          })
          if (!(await this.waitForRetry(delay, signal)))
            return accumulate(this.cancelledResult())
          lastResult = {
            success: false,
            content: '',
            error: err.message,
            duration: 0
          }
        } else {
          throw error
        }
      }
    }

    // 所有重试都失败
    return (
      lastResult || {
        success: false,
        content: '',
        error: 'Max retries exceeded',
        duration: 0
      }
    )
  }

  private cancelledResult(): AgentResult {
    return {
      success: false,
      content: '',
      error: 'ABORT_ERR: Agent invocation cancelled',
      duration: 0
    }
  }

  private async waitForRetry(
    delay: number,
    signal?: AbortSignal
  ): Promise<boolean> {
    if (signal?.aborted || this.stopped) return false
    return await new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (completed: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve(completed)
      }
      const onAbort = () => finish(false)
      const timer = setTimeout(() => finish(true), delay)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  private async runObserved(
    prompt: string,
    options: AgentExecuteOptions | undefined,
    operation: (
      runAttempt: (
        attempt: (
          effectiveOptions: AgentExecuteOptions | undefined
        ) => Promise<AgentResult>
      ) => Promise<AgentResult>,
      observedOptions: AgentExecuteOptions
    ) => Promise<AgentResult>
  ): Promise<AgentResult> {
    const startedAt = Date.now()
    const role =
      this.role === 'A' || this.role === 'B' || this.role === 'C'
        ? this.role
        : 'A'
    const limits = getContentLimits().agents[role]
    const signal = this.getExecutionSignal(options)
    if (this.stopped || signal?.aborted) return this.cancelledResult()
    const durableTaskId =
      options?.taskId && isDbInitialized() ? options.taskId : undefined
    await initializeTaskResourceBudget(durableTaskId)
    const permit = await agentConcurrencyGovernor.acquire(role, {
      taskId: options?.taskId,
      projectPath: options?.workingDirectory,
      signal,
      ...(durableTaskId
        ? {
            persistence: {
              create: createAgentQueueEntry,
              transition: transitionAgentQueueEntry
            }
          }
        : {})
    })
    const invocationId = await beginAgentInvocation({
      taskId: durableTaskId,
      role,
      provider: this.provider,
      model: this.model,
      reasoningEffort: this.reasoningEffort,
      serviceTier:
        this.provider === 'codex' && this.serviceTier === 'fast'
          ? 'priority'
          : this.serviceTier,
      prompt,
      readOnly: options?.readOnly === true,
      context: options?.invocation
    })
    const observedOptions: AgentExecuteOptions = {
      ...options,
      runtimeCorrelation: {
        invocationId: invocationId ?? `ephemeral:${randomUUID()}`
      }
    }
    try {
      const inputChars = countCharacters(prompt)
      if (inputChars > limits.inputChars) {
        const rejected: AgentResult = {
          success: false,
          content: '',
          error: `Agent ${role} input exceeds configured limit: ${inputChars}/${limits.inputChars} characters. No content was truncated.`,
          duration: 0
        }
        await finishAgentInvocation(
          invocationId,
          rejected,
          'rejected',
          this.model
        )
        return rejected
      }

      const runAttempt = async (
        attempt: (
          effectiveOptions: AgentExecuteOptions | undefined
        ) => Promise<AgentResult>
      ): Promise<AgentResult> => {
        let effectiveOptions: AgentExecuteOptions | undefined = observedOptions
        if (durableTaskId) {
          try {
            const admission = await prepareTaskBudgetAttempt(
              durableTaskId,
              invocationId,
              this.model
            )
            const attemptTimeout = Math.max(
              1,
              Math.min(
                observedOptions.timeout || this.defaultTimeout,
                admission.remainingWallClockMs
              )
            )
            const wallClockSignal = AbortSignal.timeout(
              Math.min(admission.remainingWallClockMs, 2_147_483_647)
            )
            effectiveOptions = {
              ...observedOptions,
              timeout: attemptTimeout,
              signal: observedOptions.signal
                ? AbortSignal.any([observedOptions.signal, wallClockSignal])
                : wallClockSignal,
              resourceBudget: {
                // CLI stdout and repository artifacts are independent hard dimensions. Workspace
                // artifacts are measured by the evidence capture path; do not silently apply the
                // smaller artifact remainder as an unrelated stdout cap.
                maxOutputBytes: Math.max(1, admission.remainingOutputBytes),
                maxProcessRssBytes: admission.maxProcessRssBytes,
                rssPollIntervalMs:
                  getRuntimeResourceLimits().processRssPollIntervalMs
              }
            }
          } catch (error) {
            if (error instanceof TaskBudgetExceededError) {
              return {
                success: false,
                content: '',
                error: error.message,
                duration: 0
              }
            }
            throw error
          }
        }

        const attemptResult = await attempt(effectiveOptions)
        if (durableTaskId) {
          try {
            await completeTaskBudgetAttempt(
              durableTaskId,
              invocationId,
              this.model,
              attemptResult
            )
          } catch (error) {
            if (error instanceof TaskBudgetExceededError) {
              return {
                ...attemptResult,
                success: false,
                content: '',
                error: error.message
              }
            }
            throw error
          }
        }
        return attemptResult
      }

      const result = await operation(runAttempt, observedOptions)
      const outputChars = countCharacters(result.content || '')
      if (outputChars > limits.outputChars) {
        const overflowError = `Agent ${role} output exceeds configured limit: ${outputChars}/${limits.outputChars} characters. No partial output was accepted.`
        await finishAgentInvocation(
          invocationId,
          { ...result, error: overflowError },
          'rejected',
          this.model
        )
        return {
          success: false,
          content: '',
          error: overflowError,
          duration: result.duration,
          usage: result.usage,
          data: result.data,
          resourceUsage: result.resourceUsage
        }
      }
      await finishAgentInvocation(invocationId, result, undefined, this.model)
      return result
    } catch (error: unknown) {
      const failed: AgentResult = {
        success: false,
        content: '',
        error: error instanceof Error ? error.message : String(error),
        duration: Date.now() - startedAt
      }
      await finishAgentInvocation(invocationId, failed, 'failed', this.model)
      throw error
    } finally {
      permit.release()
    }
  }

  /**
   * 执行通用任务（带重试）
   */
  async execute(
    prompt: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    const retrySafe = options?.retrySafe ?? options?.readOnly === true
    return this.runObserved(prompt, options, (runAttempt, observedOptions) => {
      if (!retrySafe)
        return runAttempt((effective) => this.executePrompt(prompt, effective))
      return this.withRetry(
        () => runAttempt((effective) => this.executePrompt(prompt, effective)),
        `execute(${this.name})`,
        this.getExecutionSignal(options),
        observedOptions
      )
    })
  }

  /**
   * 生成方案（带重试）
   */
  async generatePlan(
    requirement: string,
    context: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    const prompt = `请为以下需求生成开发方案。\n\n需求：${requirement}\n\n${context || ''}\n\n请输出你的思考过程和具体方案。`
    return this.runObserved(prompt, options, (runAttempt, observedOptions) =>
      this.withRetry(
        () => runAttempt((effective) => this.executePrompt(prompt, effective)),
        `generatePlan(${this.name})`,
        this.getExecutionSignal(options),
        observedOptions
      )
    )
  }

  /**
   * 审查方案（带重试）
   */
  async reviewPlan(
    plan: string,
    context: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    const prompt = `请审查以下开发方案，给出优化建议和潜在问题。\n\n方案：${plan}\n\n${context || ''}`
    return this.runObserved(prompt, options, (runAttempt, observedOptions) =>
      this.withRetry(
        () => runAttempt((effective) => this.executePrompt(prompt, effective)),
        `reviewPlan(${this.name})`,
        this.getExecutionSignal(options),
        observedOptions
      )
    )
  }

  /**
   * 执行开发（带重试）
   */
  async executeDevelopment(
    plan: string,
    context: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    const prompt = `请根据以下方案执行开发。\n\n方案：${plan}\n\n${context || ''}`
    return this.runObserved(prompt, options, (runAttempt, observedOptions) =>
      this.withRetry(
        () => runAttempt((effective) => this.executePrompt(prompt, effective)),
        `executeDevelopment(${this.name})`,
        this.getExecutionSignal(options),
        observedOptions
      )
    )
  }

  /**
   * 代码审查（带重试）
   */
  async reviewCode(
    code: string,
    context: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    const prompt = `请对以下代码进行审查。\n\n代码变更：${code}\n\n${context || ''}`
    return this.runObserved(prompt, options, (runAttempt, observedOptions) =>
      this.withRetry(
        () => runAttempt((effective) => this.executePrompt(prompt, effective)),
        `reviewCode(${this.name})`,
        this.getExecutionSignal(options),
        observedOptions
      )
    )
  }

  /**
   * 执行提示（由子类实现具体命令）
   */
  protected abstract executePrompt(
    prompt: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult>
}
