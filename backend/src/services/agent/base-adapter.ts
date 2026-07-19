/**
 * Agent 适配器基类
 *
 * 提供通用的 CLI 调用、结果解析和重试功能
 * 支持跨平台（Windows、macOS、Linux）
 */

import { execFile, type ChildProcess, type ExecFileOptionsWithStringEncoding } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import type { AgentAdapter, AgentExecuteOptions, AgentResult } from '../../types/agent.js'
import { terminateProcessTree } from '../../utils/process-tree.js'
import { countCharacters, getContentLimits } from '../content-limit-service.js'
import { beginAgentInvocation, finishAgentInvocation } from '../agent-invocation-service.js'

const execFileAsync = promisify(execFile)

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
    'EPIPE',
  ],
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
  protected defaultTimeout: number
  protected retryConfig: RetryConfig

  /** 活跃的子进程（用于取消执行），按 processId -> { proc, taskId } 跟踪 */
  private activeProcesses = new Map<string, { proc: ChildProcess; taskId?: string }>()

  private getOutputBufferBytes(): number {
    const role = this.role === 'A' || this.role === 'B' || this.role === 'C' ? this.role : 'A'
    const configuredChars = getContentLimits().agents[role].outputChars
    return Math.min(
      256 * 1024 * 1024,
      Math.max(10 * 1024 * 1024, configuredChars * 8 + 1024 * 1024)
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
  stop(): void {
    for (const [id, entry] of this.activeProcesses) {
      try {
        console.log(`[${this.name}] Killing process ${id}`)
        terminateProcessTree(entry.proc)
      } catch (err) {
        console.warn(`[${this.name}] Failed to kill process ${id}:`, err)
      }
    }
    this.activeProcesses.clear()
  }

  /**
   * 停止指定任务的子进程
   */
  stopByTaskId(taskId: string): void {
    for (const [id, entry] of this.activeProcesses) {
      if (entry.taskId === taskId) {
        try {
          console.log(`[${this.name}] Killing process ${id} for task ${taskId}`)
          terminateProcessTree(entry.proc)
        } catch (err) {
          console.warn(`[${this.name}] Failed to kill process ${id}:`, err)
        }
        this.activeProcesses.delete(id)
      }
    }
  }

  /**
   * 注册子进程用于跟踪
   */
  private registerProcess(proc: ChildProcess, taskId?: string): string {
    const id = randomUUID()
    this.activeProcesses.set(id, { proc, taskId })
    proc.on('exit', () => {
      this.activeProcesses.delete(id)
    })
    return id
  }

  /**
   * Runs a tracked command with a process-tree timeout. Node's built-in execFile timeout only
   * terminates the wrapper process, which can leave an Agent child running on Windows.
   */
  private runTrackedCommand(
    command: string,
    args: string[],
    options: ExecFileOptionsWithStringEncoding,
    timeout: number,
    taskId?: string
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      let timedOut = false
      let settled = false
      let forceRejectTimer: NodeJS.Timeout | undefined
      const proc = execFile(command, args, options, (error, stdout, stderr) => {
        clearTimeout(timeoutTimer)
        if (forceRejectTimer) clearTimeout(forceRejectTimer)
        if (settled) return
        settled = true
        if (error) {
          const commandError = timedOut ? new Error(`ETIMEDOUT after ${timeout}ms`) : error
          Object.assign(commandError, { stdout: stdout || '', stderr: stderr || '' })
          reject(commandError)
          return
        }
        resolve({ stdout: stdout || '', stderr: stderr || '' })
      })

      this.registerProcess(proc, taskId)
      const timeoutTimer = setTimeout(() => {
        if (proc.exitCode !== null) return
        timedOut = true
        terminateProcessTree(proc)
        // A detached descendant can keep inherited stdout/stderr handles open after the tracked
        // wrapper is gone. Do not let that prevent the task timeout from becoming durable.
        forceRejectTimer = setTimeout(() => {
          if (settled) return
          settled = true
          const commandError = new Error(`ETIMEDOUT after ${timeout}ms`)
          Object.assign(commandError, { stdout: '', stderr: '' })
          reject(commandError)
        }, 5000)
      }, timeout)
    })
  }

  private getCommandFailure(error: unknown): { content: string; error: string } {
    const err = error instanceof Error ? error : new Error(String(error))
    const processError = err as Error & {
      code?: string | number
      stdout?: string | Buffer
      stderr?: string | Buffer
    }
    const content = processError.stdout ? String(processError.stdout).trim() : ''
    const stderr = processError.stderr ? String(processError.stderr).trim() : ''
    const message = err.message.trim()
    let details: string
    if (/^ETIMEDOUT\b/i.test(message)) {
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
    return { content, error: details || 'Command failed' }
  }

  /**
   * 检查 Agent 是否可用
   */
  async isAvailable(): Promise<boolean> {
    try {
      if (isWindows) {
        const result = await this.executeWindowsPowerShell(
          `& ${this.powerShellQuote(this.cliPath)} --version`,
          { timeout: 5000 }
        )
        return result.success
      }
      await execFileAsync(this.cliPath, ['--version'], {
        timeout: 5000,
        windowsHide: true,
      })
      return true
    } catch {
      return false
    }
  }

  /**
   * 执行 CLI 命令（跟踪子进程以支持取消）
   */
  protected async executeCli(args: string[], options?: AgentExecuteOptions): Promise<AgentResult> {
    const startTime = Date.now()
    const timeout = options?.timeout || this.defaultTimeout

    try {
      console.log(
        `[${this.name}] Executing: ${this.cliPath} ${args.join(' ').substring(0, 200)}...`
      )

      const result = await this.runTrackedCommand(
        this.cliPath,
        args,
        {
          cwd: options?.workingDirectory,
          maxBuffer: this.getOutputBufferBytes(),
          windowsHide: true,
          encoding: 'utf8',
        },
        timeout,
        options?.taskId
      )

      const duration = Date.now() - startTime

      if (result.stderr) {
        console.warn(`[${this.name}] Stderr: ${result.stderr.substring(0, 500)}`)
      }

      return {
        success: true,
        content: result.stdout.trim(),
        duration,
      }
    } catch (error: unknown) {
      const duration = Date.now() - startTime
      const failure = this.getCommandFailure(error)
      console.error(`[${this.name}] Execution failed:`, failure.error.substring(0, 500))

      return {
        success: false,
        content: failure.content,
        error: failure.error,
        duration,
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
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    if (isWindows) {
      return this.executeWindowsPowerShell(script, options)
    } else {
      return this.executeUnixShell(script, options)
    }
  }

  /**
   * Windows PowerShell 执行（跟踪子进程以支持取消）
   */
  private async executeWindowsPowerShell(
    script: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    const startTime = Date.now()
    const timeout = options?.timeout || this.defaultTimeout
    const encodingPrelude = [
      '$ErrorActionPreference = "Stop"',
      '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new()',
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()',
      '$OutputEncoding = [System.Text.UTF8Encoding]::new()',
    ].join('; ')
    const exitCodeCheck =
      'if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }'

    try {
      console.log(`[${this.name}] Executing PowerShell script...`)

      const result = await this.runTrackedCommand(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `${encodingPrelude}\n${script}\n${exitCodeCheck}`,
        ],
        {
          cwd: options?.workingDirectory,
          maxBuffer: this.getOutputBufferBytes(),
          windowsHide: true,
          encoding: 'utf8',
        },
        timeout,
        options?.taskId
      )

      const duration = Date.now() - startTime

      if (result.stderr) {
        console.warn(`[${this.name}] Stderr: ${String(result.stderr).substring(0, 500)}`)
      }

      return {
        success: true,
        content: String(result.stdout).trim(),
        duration,
      }
    } catch (error: unknown) {
      const duration = Date.now() - startTime
      const failure = this.getCommandFailure(error)

      console.error(`[${this.name}] Execution failed:`, failure.error.substring(0, 500))

      return {
        success: false,
        content: failure.content,
        error: failure.error,
        duration,
      }
    }
  }

  /**
   * Unix Shell 执行（macOS/Linux，跟踪子进程以支持取消）
   */
  private async executeUnixShell(
    script: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    const startTime = Date.now()
    const timeout = options?.timeout || this.defaultTimeout

    try {
      console.log(`[${this.name}] Executing bash script...`)

      // 将 PowerShell 风格的脚本转换为 bash 风格
      const bashScript = this.convertToBashScript(script)

      const result = await this.runTrackedCommand(
        '/bin/bash',
        ['-c', bashScript],
        {
          cwd: options?.workingDirectory,
          maxBuffer: this.getOutputBufferBytes(),
          encoding: 'utf8',
          env: {
            ...process.env,
            LANG: 'en_US.UTF-8',
            LC_ALL: 'en_US.UTF-8',
          },
        },
        timeout,
        options?.taskId
      )

      const duration = Date.now() - startTime

      if (result.stderr) {
        console.warn(`[${this.name}] Stderr: ${String(result.stderr).substring(0, 500)}`)
      }

      return {
        success: true,
        content: String(result.stdout).trim(),
        duration,
      }
    } catch (error: unknown) {
      const duration = Date.now() - startTime
      const failure = this.getCommandFailure(error)

      console.error(`[${this.name}] Execution failed:`, failure.error.substring(0, 500))

      return {
        success: false,
        content: failure.content,
        error: failure.error,
        duration,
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
    bash = bash.replace(/\$\w+\s*\|\s*&\s*'([^']+)'\s+(.+)/g, 'echo "$prompt" | "$1" $2')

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
    writeFileSync(file, content, 'utf-8')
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
    return this.retryConfig.retryableErrors.some(pattern =>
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
    context: string = 'operation'
  ): Promise<AgentResult> {
    let lastResult: AgentResult | null = null

    for (let attempt = 0; attempt <= this.retryConfig.maxRetries; attempt++) {
      try {
        const result = await operation()

        // 成功或不可重试的失败直接返回
        if (result.success || !this.isRetryableError(result.error)) {
          return result
        }

        lastResult = result

        // 还有重试机会
        if (attempt < this.retryConfig.maxRetries) {
          const delay = this.getRetryDelay(attempt)
          console.warn(
            `[${this.name}] ${context} failed (attempt ${attempt + 1}/${this.retryConfig.maxRetries + 1}), ` +
              `retrying in ${delay}ms... Error: ${result.error?.substring(0, 200)}`
          )
          await new Promise(resolve => setTimeout(resolve, delay))
        }
      } catch (error: unknown) {
        // 未预期的异常
        const err = error instanceof Error ? error : new Error(String(error))
        if (attempt < this.retryConfig.maxRetries && this.isRetryableError(err)) {
          const delay = this.getRetryDelay(attempt)
          console.warn(
            `[${this.name}] ${context} threw (attempt ${attempt + 1}/${this.retryConfig.maxRetries + 1}), ` +
              `retrying in ${delay}ms... Error: ${err.message.substring(0, 200)}`
          )
          await new Promise(resolve => setTimeout(resolve, delay))
          lastResult = {
            success: false,
            content: '',
            error: err.message,
            duration: 0,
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
        duration: 0,
      }
    )
  }

  private async runObserved(
    prompt: string,
    options: AgentExecuteOptions | undefined,
    operation: () => Promise<AgentResult>
  ): Promise<AgentResult> {
    const startedAt = Date.now()
    const role = this.role === 'A' || this.role === 'B' || this.role === 'C' ? this.role : 'A'
    const limits = getContentLimits().agents[role]
    const invocationId = await beginAgentInvocation({
      taskId: options?.taskId,
      role,
      provider: this.provider,
      model: this.model,
      prompt,
      readOnly: options?.readOnly === true,
      context: options?.invocation,
    })
    const inputChars = countCharacters(prompt)
    if (inputChars > limits.inputChars) {
      const rejected: AgentResult = {
        success: false,
        content: '',
        error: `Agent ${role} input exceeds configured limit: ${inputChars}/${limits.inputChars} characters. No content was truncated.`,
        duration: 0,
      }
      await finishAgentInvocation(invocationId, rejected, 'rejected')
      return rejected
    }

    try {
      const result = await operation()
      const outputChars = countCharacters(result.content || '')
      if (outputChars > limits.outputChars) {
        const overflowError = `Agent ${role} output exceeds configured limit: ${outputChars}/${limits.outputChars} characters. No partial output was accepted.`
        await finishAgentInvocation(invocationId, { ...result, error: overflowError }, 'rejected')
        return {
          success: false,
          content: '',
          error: overflowError,
          duration: result.duration,
          usage: result.usage,
          data: result.data,
        }
      }
      await finishAgentInvocation(invocationId, result)
      return result
    } catch (error: unknown) {
      const failed: AgentResult = {
        success: false,
        content: '',
        error: error instanceof Error ? error.message : String(error),
        duration: Date.now() - startedAt,
      }
      await finishAgentInvocation(invocationId, failed, 'failed')
      throw error
    }
  }

  /**
   * 执行通用任务（带重试）
   */
  async execute(prompt: string, options?: AgentExecuteOptions): Promise<AgentResult> {
    const retrySafe = options?.retrySafe ?? options?.readOnly === true
    return this.runObserved(prompt, options, () => {
      if (!retrySafe) return this.executePrompt(prompt, options)
      return this.withRetry(() => this.executePrompt(prompt, options), `execute(${this.name})`)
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
    return this.runObserved(prompt, options, () =>
      this.withRetry(() => this.executePrompt(prompt, options), `generatePlan(${this.name})`)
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
    return this.runObserved(prompt, options, () =>
      this.withRetry(() => this.executePrompt(prompt, options), `reviewPlan(${this.name})`)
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
    return this.runObserved(prompt, options, () =>
      this.withRetry(() => this.executePrompt(prompt, options), `executeDevelopment(${this.name})`)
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
    return this.runObserved(prompt, options, () =>
      this.withRetry(() => this.executePrompt(prompt, options), `reviewCode(${this.name})`)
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
