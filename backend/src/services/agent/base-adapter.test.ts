import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BaseAgentAdapter, type RetryConfig } from './base-adapter.js'
import type { AgentExecuteOptions, AgentResult } from '../../types/agent.js'

// 创建可测试的具体实现
class TestAdapter extends BaseAgentAdapter {
  readonly role = 'A' as const
  readonly name = 'TestAgent'
  private executeFn: () => Promise<AgentResult>

  constructor(
    executeFn: () => Promise<AgentResult>,
    retryConfig?: Partial<RetryConfig>
  ) {
    super('test-cli', undefined, 5000, retryConfig)
    this.executeFn = executeFn
  }

  protected async executePrompt(
    _prompt: string,
    _options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    return this.executeFn()
  }

  // 暴露 protected 方法供测试
  public testIsRetryableError(error: unknown): boolean {
    return this.isRetryableError(error)
  }

  public testGetRetryDelay(attempt: number): number {
    return this.getRetryDelay(attempt)
  }

  public testWithRetry(
    operation: () => Promise<AgentResult>,
    signal?: AbortSignal
  ): Promise<AgentResult> {
    return this.withRetry(operation, 'test', signal)
  }
}

class ProcessAdapter extends BaseAgentAdapter {
  readonly role = 'A' as const
  readonly name = 'ProcessTestAgent'

  constructor(timeout = 10000) {
    super(process.execPath, undefined, timeout, { maxRetries: 0 })
  }

  protected executePrompt(
    _prompt: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    return this.executeCli([String(options?.sessionId)], options, {
      needsProviderCredentials: true
    })
  }
}

class CodexEnvironmentProcessAdapter extends ProcessAdapter {
  readonly provider = 'codex' as const
}

class ClaudeEnvironmentProcessAdapter extends ProcessAdapter {
  readonly provider = 'claude-code' as const
}

class CodeWhaleEnvironmentProcessAdapter extends ProcessAdapter {
  readonly provider = 'codewhale' as const
}

class VersionProbeAdapter extends BaseAgentAdapter {
  readonly role = 'A' as const
  readonly name = 'VersionProbe'
  override readonly provider: 'codex' | 'claude-code' | 'codewhale'

  constructor(
    provider: 'codex' | 'claude-code' | 'codewhale',
    cliPath: string
  ) {
    super(cliPath, undefined, 60000, { maxRetries: 0 })
    this.provider = provider
  }

  protected getVersionProbeTimeoutMs(): number {
    return 60000
  }

  protected executePrompt(): Promise<AgentResult> {
    throw new Error('Version probe adapter does not execute prompts')
  }
}

class CodexAuxiliaryShellAdapter extends BaseAgentAdapter {
  readonly role = 'A' as const
  readonly name = 'CodexAuxiliaryShell'
  readonly provider = 'codex' as const

  constructor() {
    super(process.execPath, undefined, 60000, { maxRetries: 0 })
  }

  runScript(scriptPath: string): Promise<AgentResult> {
    const script =
      process.platform === 'win32'
        ? `& ${this.powerShellQuote(process.execPath)} ${this.powerShellQuote(scriptPath)}`
        : `${this.unixShellQuote(process.execPath)} ${this.unixShellQuote(scriptPath)}`
    return this.executePowerShell(script)
  }

  protected executePrompt(): Promise<AgentResult> {
    throw new Error('Auxiliary shell adapter does not execute prompts')
  }
}

async function withEnvironment(
  values: Record<string, string>,
  operation: () => Promise<void>
): Promise<void> {
  const previous = new Map<string, string | undefined>()
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, process.env[name])
    process.env[name] = value
  }
  try {
    await operation()
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

describe('BaseAgentAdapter', () => {
  describe('isRetryableError', () => {
    it('detects ETIMEDOUT', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      assert.ok(adapter.testIsRetryableError({ message: 'connect ETIMEDOUT' }))
    })

    it('detects ECONNRESET', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      assert.ok(adapter.testIsRetryableError({ message: 'read ECONNRESET' }))
    })

    it('detects timeout', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      assert.ok(adapter.testIsRetryableError({ message: 'Connection timeout' }))
    })

    it('detects socket hang up', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      assert.ok(adapter.testIsRetryableError({ message: 'socket hang up' }))
    })

    it('rejects non-retryable errors', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      assert.ok(!adapter.testIsRetryableError({ message: 'Invalid input' }))
    })

    it('handles null error', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      assert.ok(!adapter.testIsRetryableError(null))
    })

    it('handles undefined error', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      assert.ok(!adapter.testIsRetryableError(undefined))
    })

    it('is case insensitive', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      assert.ok(adapter.testIsRetryableError({ message: 'ETIMEDOUT' }))
      assert.ok(adapter.testIsRetryableError({ message: 'etimedout' }))
    })
  })

  describe('getRetryDelay', () => {
    it('returns base delay for first attempt', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      assert.equal(adapter.testGetRetryDelay(0), 1000)
    })

    it('exponentially increases delay', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      assert.equal(adapter.testGetRetryDelay(1), 2000)
      assert.equal(adapter.testGetRetryDelay(2), 4000)
    })

    it('caps at maxDelayMs', () => {
      const adapter = new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      }))
      const delay = adapter.testGetRetryDelay(10) // 1000 * 2^10 = 1024000, but capped at 10000
      assert.equal(delay, 10000)
    })
  })

  describe('withRetry', () => {
    it('returns success on first try', async () => {
      let callCount = 0
      const adapter = new TestAdapter(async () => {
        callCount++
        return { success: true, content: 'ok', duration: 0 }
      })

      const result = await adapter.testWithRetry(async () => {
        callCount++
        return { success: true, content: 'ok', duration: 0 }
      })

      assert.ok(result.success)
      assert.equal(result.content, 'ok')
      assert.equal(callCount, 1)
    })

    it('does not retry non-retryable failure', async () => {
      let callCount = 0
      const result = await new TestAdapter(async () => ({
        success: true,
        content: '',
        duration: 0
      })).testWithRetry(async () => {
        callCount++
        return {
          success: false,
          content: '',
          error: 'Invalid input',
          duration: 0
        }
      })

      assert.ok(!result.success)
      assert.equal(callCount, 1)
    })

    it('retries retryable failures', async () => {
      let callCount = 0
      const adapter = new TestAdapter(
        async () => ({ success: true, content: '', duration: 0 }),
        { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 } // 快速重试用于测试
      )

      const result = await adapter.testWithRetry(async () => {
        callCount++
        if (callCount < 3) {
          return {
            success: false,
            content: '',
            error: 'ETIMEDOUT',
            duration: 0
          }
        }
        return { success: true, content: 'ok', duration: 0 }
      })

      assert.ok(result.success)
      assert.equal(result.content, 'ok')
      assert.equal(callCount, 3)
    })

    it('returns last failure after max retries', async () => {
      let callCount = 0
      const adapter = new TestAdapter(
        async () => ({ success: true, content: '', duration: 0 }),
        {
          maxRetries: 2,
          baseDelayMs: 10,
          maxDelayMs: 100
        }
      )

      const result = await adapter.testWithRetry(async () => {
        callCount++
        return { success: false, content: '', error: 'ETIMEDOUT', duration: 0 }
      })

      assert.ok(!result.success)
      assert.equal(callCount, 3) // 1 initial + 2 retries
    })

    it('preserves provider usage and raw resource totals across retry attempts', async () => {
      let callCount = 0
      const adapter = new TestAdapter(
        async () => ({ success: true, content: '', duration: 0 }),
        {
          maxRetries: 1,
          baseDelayMs: 1,
          maxDelayMs: 1
        }
      )
      const result = await adapter.testWithRetry(async () => {
        callCount++
        return {
          success: callCount === 2,
          content: callCount === 2 ? 'ok' : '',
          error: callCount === 1 ? 'ETIMEDOUT' : undefined,
          duration: 5,
          usage: { inputTokens: 10, outputTokens: 2 },
          resourceUsage: {
            observedOutputBytes: 100,
            peakProcessRssBytes: callCount * 1000
          }
        }
      })
      assert.deepEqual(result.usage, { inputTokens: 20, outputTokens: 4 })
      assert.deepEqual(result.resourceUsage, {
        observedOutputBytes: 200,
        peakProcessRssBytes: 2000
      })
      assert.equal(result.duration, 10)
    })

    it('handles thrown retryable errors', async () => {
      let callCount = 0
      const adapter = new TestAdapter(
        async () => ({ success: true, content: '', duration: 0 }),
        {
          maxRetries: 1,
          baseDelayMs: 10,
          maxDelayMs: 100
        }
      )

      const result = await adapter.testWithRetry(async () => {
        callCount++
        if (callCount < 2) {
          throw new Error('ETIMEDOUT')
        }
        return { success: true, content: 'ok', duration: 0 }
      })

      assert.ok(result.success)
      assert.equal(callCount, 2)
    })

    it('does not retry non-retryable thrown errors', async () => {
      let callCount = 0
      const adapter = new TestAdapter(
        async () => ({ success: true, content: '', duration: 0 }),
        {
          maxRetries: 2,
          baseDelayMs: 10,
          maxDelayMs: 100
        }
      )

      try {
        await adapter.testWithRetry(async () => {
          callCount++
          throw new Error('Invalid input')
        })
        assert.fail('Should have thrown')
      } catch (err: unknown) {
        assert.ok(err instanceof Error)
        assert.equal(err.message, 'Invalid input')
        assert.equal(callCount, 1)
      }
    })

    it('respects custom retry config', async () => {
      let callCount = 0
      const adapter = new TestAdapter(
        async () => ({ success: true, content: '', duration: 0 }),
        { maxRetries: 0, baseDelayMs: 10, maxDelayMs: 100 } // 不重试
      )

      const result = await adapter.testWithRetry(async () => {
        callCount++
        return { success: false, content: '', error: 'ETIMEDOUT', duration: 0 }
      })

      assert.ok(!result.success)
      assert.equal(callCount, 1) // 没有重试
    })

    it('cancels retry backoff without launching another attempt', async () => {
      let callCount = 0
      const adapter = new TestAdapter(
        async () => ({ success: true, content: '', duration: 0 }),
        {
          maxRetries: 2,
          baseDelayMs: 10_000,
          maxDelayMs: 10_000
        }
      )
      const controller = new AbortController()
      const resultPromise = adapter.testWithRetry(async () => {
        callCount++
        return { success: false, content: '', error: 'ETIMEDOUT', duration: 0 }
      }, controller.signal)

      await new Promise((resolve) => setTimeout(resolve, 25))
      controller.abort()
      const result = await resultPromise
      assert.equal(result.success, false)
      assert.match(result.error || '', /ABORT_ERR/)
      assert.equal(callCount, 1)
    })
  })

  describe('execute with retry', () => {
    it('retries on retryable CLI failure', async () => {
      let callCount = 0
      const adapter = new TestAdapter(
        async () => {
          callCount++
          if (callCount < 2) {
            return {
              success: false,
              content: '',
              error: 'ETIMEDOUT',
              duration: 0
            }
          }
          return { success: true, content: 'ok', duration: 0 }
        },
        { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 }
      )

      const result = await adapter.execute('test prompt', { readOnly: true })

      assert.ok(result.success)
      assert.equal(callCount, 2)
    })

    it('does not replay a writable task after a retryable failure', async () => {
      let callCount = 0
      const adapter = new TestAdapter(
        async () => {
          callCount++
          return {
            success: false,
            content: '',
            error: 'ETIMEDOUT',
            duration: 0
          }
        },
        { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 }
      )

      const result = await adapter.execute('write files', {
        taskId: 'writable-task',
        workingDirectory: process.cwd()
      })

      assert.equal(result.success, false)
      assert.equal(callCount, 1)
    })

    it('does not launch a new call for a task after stopByTaskId', async () => {
      let callCount = 0
      const adapter = new TestAdapter(async () => {
        callCount++
        return { success: true, content: 'unexpected', duration: 0 }
      })

      await adapter.stopByTaskId('stopped-task')
      const result = await adapter.execute('read', {
        taskId: 'stopped-task',
        readOnly: true
      })
      assert.equal(result.success, false)
      assert.match(result.error || '', /ABORT_ERR/)
      assert.equal(callCount, 0)
    })

    it('cannot restart a stopped task from BaseAdapter retry backoff', async () => {
      let callCount = 0
      let firstAttempt!: () => void
      const attempted = new Promise<void>((resolve) => {
        firstAttempt = resolve
      })
      const adapter = new TestAdapter(
        async () => {
          callCount++
          firstAttempt()
          return {
            success: false,
            content: '',
            error: 'ETIMEDOUT',
            duration: 0
          }
        },
        { maxRetries: 5, baseDelayMs: 10_000, maxDelayMs: 10_000 }
      )

      const execution = adapter.execute('read', {
        taskId: 'stop-during-retry',
        readOnly: true
      })
      await attempted
      await adapter.stopByTaskId('stop-during-retry')
      const result = await execution
      assert.equal(result.success, false)
      assert.match(result.error || '', /ABORT_ERR/)
      assert.equal(callCount, 1)
    })
  })

  describe('process lifecycle', () => {
    it('scrubs provider version-probe children before any inference request', async () => {
      const directory = mkdtempSync(
        join(tmpdir(), 'agent-version-environment-')
      )
      const probeScript = join(directory, 'probe.cjs')
      const probeOutput = join(directory, 'probe.json')
      const launcher = join(
        directory,
        process.platform === 'win32' ? 'probe.cmd' : 'probe.sh'
      )
      writeFileSync(
        probeScript,
        `require('fs').writeFileSync(${JSON.stringify(probeOutput)}, JSON.stringify({
          openai: 'OPENAI_API_KEY' in process.env,
          openaiBase: 'OPENAI_BASE_URL' in process.env,
          anthropic: 'ANTHROPIC_API_KEY' in process.env,
          anthropicBase: 'ANTHROPIC_BASE_URL' in process.env,
          deepseek: 'DEEPSEEK_API_KEY' in process.env,
          deepseekBase: 'DEEPSEEK_BASE_URL' in process.env,
          control: 'AI_FACTORY_CONTROL_TOKEN' in process.env,
          mysql: 'AI_FACTORY_MYSQL_PASSWORD' in process.env,
          canary: 'AI_FACTORY_ENV_CANARY' in process.env
        })); console.log('probe-ok')\n`
      )
      if (process.platform === 'win32') {
        writeFileSync(
          launcher,
          `@echo off\r\n"${process.execPath}" "${probeScript}"\r\n`
        )
      } else {
        const shellQuote = (value: string) =>
          `'${value.replace(/'/g, `'"'"'`)}'`
        writeFileSync(
          launcher,
          `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(probeScript)}\n`
        )
        chmodSync(launcher, 0o700)
      }
      try {
        await withEnvironment(
          {
            OPENAI_API_KEY: 'provider-openai-key-value',
            OPENAI_BASE_URL: 'https://api.openai.example/v1',
            ANTHROPIC_API_KEY: 'anthropic-example-secret',
            ANTHROPIC_BASE_URL: 'https://api.anthropic.example',
            DEEPSEEK_API_KEY: 'deepseek-example-secret',
            DEEPSEEK_BASE_URL: 'https://api.deepseek.example',
            AI_FACTORY_CONTROL_TOKEN: 'control-example-secret',
            AI_FACTORY_MYSQL_PASSWORD: 'database-example-secret',
            AI_FACTORY_ENV_CANARY: 'must-not-cross-process-boundary'
          },
          async () => {
            const adapters = [
              new VersionProbeAdapter('codex', launcher),
              new VersionProbeAdapter('claude-code', launcher),
              new VersionProbeAdapter('codewhale', launcher)
            ]
            for (const adapter of adapters) {
              assert.equal(await adapter.isAvailable(), true)
              assert.deepEqual(JSON.parse(readFileSync(probeOutput, 'utf8')), {
                openai: false,
                openaiBase: false,
                anthropic: false,
                anthropicBase: false,
                deepseek: false,
                deepseekBase: false,
                control: false,
                mysql: false,
                canary: false
              })
            }
          }
        )
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })

    it('passes only the current provider credential environment to the CLI', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'agent-environment-policy-'))
      const script = join(directory, 'inspect-environment.cjs')
      writeFileSync(
        script,
        `console.log(JSON.stringify({
          openai: process.env.OPENAI_API_KEY || null,
          openaiBase: process.env.OPENAI_BASE_URL || null,
          anthropic: process.env.ANTHROPIC_API_KEY || null,
          anthropicBase: process.env.ANTHROPIC_BASE_URL || null,
          deepseek: process.env.DEEPSEEK_API_KEY || null,
          deepseekBase: process.env.DEEPSEEK_BASE_URL || null,
          control: 'AI_FACTORY_CONTROL_TOKEN' in process.env,
          mysql: 'AI_FACTORY_MYSQL_PASSWORD' in process.env,
          canary: 'AI_FACTORY_ENV_CANARY' in process.env,
          path: Boolean(process.env.PATH || process.env.Path),
          temp: Boolean(process.env.TEMP || process.env.TMP || process.env.TMPDIR)
        }))\n`
      )
      try {
        await withEnvironment(
          {
            OPENAI_API_KEY: 'provider-openai-key-value',
            OPENAI_BASE_URL: 'https://api.openai.example/v1',
            ANTHROPIC_API_KEY: 'redacted-anthropic-value',
            ANTHROPIC_BASE_URL: 'https://api.anthropic.example',
            DEEPSEEK_API_KEY: 'redacted-deepseek-value',
            DEEPSEEK_BASE_URL: 'https://api.deepseek.example',
            AI_FACTORY_CONTROL_TOKEN: 'redacted-control-value',
            AI_FACTORY_MYSQL_PASSWORD: 'redacted-database-value',
            AI_FACTORY_ENV_CANARY: 'must-not-cross-process-boundary'
          },
          async () => {
            const cases = [
              {
                adapter: new CodexEnvironmentProcessAdapter(),
                expected: {
                  openai: 'provider-openai-key-value',
                  openaiBase: 'https://api.openai.example/v1',
                  anthropic: null,
                  anthropicBase: null,
                  deepseek: null,
                  deepseekBase: null
                }
              },
              {
                adapter: new ClaudeEnvironmentProcessAdapter(),
                expected: {
                  openai: null,
                  openaiBase: null,
                  anthropic: 'redacted-anthropic-value',
                  anthropicBase: 'https://api.anthropic.example',
                  deepseek: null,
                  deepseekBase: null
                }
              },
              {
                adapter: new CodeWhaleEnvironmentProcessAdapter(),
                expected: {
                  openai: null,
                  openaiBase: null,
                  anthropic: null,
                  anthropicBase: null,
                  deepseek: 'redacted-deepseek-value',
                  deepseekBase: 'https://api.deepseek.example'
                }
              }
            ]
            for (const { adapter, expected } of cases) {
              const result = await adapter.execute('inspect environment', {
                sessionId: script
              })
              assert.equal(result.success, true, result.error)
              assert.deepEqual(JSON.parse(result.content), {
                ...expected,
                control: false,
                mysql: false,
                canary: false,
                path: true,
                temp: true
              })
            }
          }
        )
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })

    it('keeps provider credentials out of auxiliary shell commands by default', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'agent-aux-environment-'))
      const script = join(directory, 'inspect-aux-environment.cjs')
      writeFileSync(
        script,
        `console.log(JSON.stringify({
          openai: 'OPENAI_API_KEY' in process.env,
          openaiBase: 'OPENAI_BASE_URL' in process.env,
          anthropic: 'ANTHROPIC_API_KEY' in process.env,
          deepseek: 'DEEPSEEK_API_KEY' in process.env
        }))\n`
      )
      try {
        await withEnvironment(
          {
            OPENAI_API_KEY: 'provider-openai-key-value',
            OPENAI_BASE_URL: 'https://api.openai.example/v1',
            ANTHROPIC_API_KEY: 'redacted-anthropic-value',
            DEEPSEEK_API_KEY: 'redacted-deepseek-value'
          },
          async () => {
            const result = await new CodexAuxiliaryShellAdapter().runScript(
              script
            )
            assert.equal(result.success, true, result.error)
            assert.deepEqual(JSON.parse(result.content), {
              openai: false,
              openaiBase: false,
              anthropic: false,
              deepseek: false
            })
          }
        )
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })

    it('keeps Agent prompt and stderr out of console while retaining task/run/invocation correlation', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'agent-safe-log-'))
      const script = join(directory, 'failure.cjs')
      const prompt = 'private payroll implementation prompt'
      const secret = 'token=process-secret-123456'
      writeFileSync(
        script,
        `console.error(${JSON.stringify(`${prompt}; token=${secret}`)}); process.exit(2);\n`
      )
      const lines: string[] = []
      const originalLog = console.log
      const originalWarn = console.warn
      const originalError = console.error
      const capture = (...values: unknown[]) => lines.push(values.join(' '))
      console.log = capture
      console.warn = capture
      console.error = capture

      try {
        const result = await new ProcessAdapter().execute(prompt, {
          taskId: '91',
          sessionId: script,
          invocation: { phase: 'execute', runId: '92' }
        })
        assert.equal(result.success, false)
        // The task-visible result remains actionable; only the stdout/stderr log boundary redacts.
        assert.match(result.error || '', /token=process-secret/)
        const serialized = lines.join('\n')
        assert.equal(serialized.includes(prompt), false)
        assert.equal(serialized.includes(secret), false)
        const failed = lines
          .map((line) => JSON.parse(line) as Record<string, unknown>)
          .find((entry) => entry.eventType === 'agent.process_failed')
        assert.ok(failed)
        assert.equal(failed.taskId, '91')
        assert.equal(failed.runId, '92')
        assert.match(String(failed.invocationId), /^ephemeral:[0-9a-f-]{36}$/)
        assert.match(String(failed.errorSha256), /^[a-f0-9]{64}$/)
      } finally {
        console.log = originalLog
        console.warn = originalWarn
        console.error = originalError
        rmSync(directory, { recursive: true, force: true })
      }
    })

    it('preserves child stdout and stderr when a CLI exits unsuccessfully', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'agent-failure-output-'))
      const script = join(directory, 'failure.cjs')
      writeFileSync(
        script,
        `console.log('partial output'); console.error('specific failure'); process.exit(2);\n`
      )

      try {
        const result = await new ProcessAdapter().execute('run', {
          sessionId: script
        })
        assert.equal(result.success, false)
        assert.equal(result.content, 'partial output')
        assert.match(result.error || '', /specific failure/)
        assert.doesNotMatch(result.error || '', /Command failed:/)
        assert.doesNotMatch(
          result.error || '',
          new RegExp(script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        )
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })

    it('stops the complete child process tree for a task', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'agent-process-tree-'))
      const script = join(directory, 'parent.cjs')
      const marker = join(directory, 'grandchild-finished.txt')
      const childCode = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 1200)`
      writeFileSync(
        script,
        `const { spawn } = require('child_process');\nspawn(process.execPath, ['-e', ${JSON.stringify(childCode)}], { stdio: 'ignore' });\nsetTimeout(() => {}, 10000);\n`
      )

      try {
        const adapter = new ProcessAdapter()
        const execution = adapter.execute('run', {
          taskId: 'tree-task',
          sessionId: script
        })
        await new Promise((resolve) => setTimeout(resolve, 300))
        adapter.stopByTaskId('tree-task')
        const result = await execution
        assert.equal(result.success, false)
        await new Promise((resolve) => setTimeout(resolve, 1600))
        assert.equal(existsSync(marker), false)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })

    it('kills the complete child process tree on timeout', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'agent-timeout-tree-'))
      const script = join(directory, 'parent.cjs')
      const marker = join(directory, 'grandchild-finished.txt')
      const childCode = `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 900)`
      writeFileSync(
        script,
        `const { spawn } = require('child_process');\nspawn(process.execPath, ['-e', ${JSON.stringify(childCode)}], { stdio: 'ignore' });\nsetTimeout(() => {}, 10000);\n`
      )

      try {
        const result = await new ProcessAdapter(150).execute('run', {
          taskId: 'timeout-tree-task',
          sessionId: script
        })
        assert.equal(result.success, false)
        assert.match(result.error || '', /ETIMEDOUT/)
        await new Promise((resolve) => setTimeout(resolve, 1200))
        assert.equal(existsSync(marker), false)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })
  })
})
