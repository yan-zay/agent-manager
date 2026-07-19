import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BaseAgentAdapter, type RetryConfig } from './base-adapter.js'
import type { AgentExecuteOptions, AgentResult } from '../../types/agent.js'

// 创建可测试的具体实现
class TestAdapter extends BaseAgentAdapter {
  readonly role = 'A' as const
  readonly name = 'TestAgent'
  private executeFn: () => Promise<AgentResult>

  constructor(executeFn: () => Promise<AgentResult>, retryConfig?: Partial<RetryConfig>) {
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

  public testWithRetry(operation: () => Promise<AgentResult>): Promise<AgentResult> {
    return this.withRetry(operation, 'test')
  }
}

class ProcessAdapter extends BaseAgentAdapter {
  readonly role = 'A' as const
  readonly name = 'ProcessTestAgent'

  constructor(timeout = 10000) {
    super(process.execPath, undefined, timeout, { maxRetries: 0 })
  }

  protected executePrompt(_prompt: string, options?: AgentExecuteOptions): Promise<AgentResult> {
    return this.executeCli([String(options?.sessionId)], options)
  }
}

describe('BaseAgentAdapter', () => {
  describe('isRetryableError', () => {
    it('detects ETIMEDOUT', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
      assert.ok(adapter.testIsRetryableError({ message: 'connect ETIMEDOUT' }))
    })

    it('detects ECONNRESET', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
      assert.ok(adapter.testIsRetryableError({ message: 'read ECONNRESET' }))
    })

    it('detects timeout', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
      assert.ok(adapter.testIsRetryableError({ message: 'Connection timeout' }))
    })

    it('detects socket hang up', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
      assert.ok(adapter.testIsRetryableError({ message: 'socket hang up' }))
    })

    it('rejects non-retryable errors', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
      assert.ok(!adapter.testIsRetryableError({ message: 'Invalid input' }))
    })

    it('handles null error', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
      assert.ok(!adapter.testIsRetryableError(null))
    })

    it('handles undefined error', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
      assert.ok(!adapter.testIsRetryableError(undefined))
    })

    it('is case insensitive', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
      assert.ok(adapter.testIsRetryableError({ message: 'ETIMEDOUT' }))
      assert.ok(adapter.testIsRetryableError({ message: 'etimedout' }))
    })
  })

  describe('getRetryDelay', () => {
    it('returns base delay for first attempt', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
      assert.equal(adapter.testGetRetryDelay(0), 1000)
    })

    it('exponentially increases delay', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
      assert.equal(adapter.testGetRetryDelay(1), 2000)
      assert.equal(adapter.testGetRetryDelay(2), 4000)
    })

    it('caps at maxDelayMs', () => {
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }))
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
        duration: 0,
      })).testWithRetry(async () => {
        callCount++
        return { success: false, content: '', error: 'Invalid input', duration: 0 }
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
          return { success: false, content: '', error: 'ETIMEDOUT', duration: 0 }
        }
        return { success: true, content: 'ok', duration: 0 }
      })

      assert.ok(result.success)
      assert.equal(result.content, 'ok')
      assert.equal(callCount, 3)
    })

    it('returns last failure after max retries', async () => {
      let callCount = 0
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }), {
        maxRetries: 2,
        baseDelayMs: 10,
        maxDelayMs: 100,
      })

      const result = await adapter.testWithRetry(async () => {
        callCount++
        return { success: false, content: '', error: 'ETIMEDOUT', duration: 0 }
      })

      assert.ok(!result.success)
      assert.equal(callCount, 3) // 1 initial + 2 retries
    })

    it('handles thrown retryable errors', async () => {
      let callCount = 0
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }), {
        maxRetries: 1,
        baseDelayMs: 10,
        maxDelayMs: 100,
      })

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
      const adapter = new TestAdapter(async () => ({ success: true, content: '', duration: 0 }), {
        maxRetries: 2,
        baseDelayMs: 10,
        maxDelayMs: 100,
      })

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
  })

  describe('execute with retry', () => {
    it('retries on retryable CLI failure', async () => {
      let callCount = 0
      const adapter = new TestAdapter(
        async () => {
          callCount++
          if (callCount < 2) {
            return { success: false, content: '', error: 'ETIMEDOUT', duration: 0 }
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
          return { success: false, content: '', error: 'ETIMEDOUT', duration: 0 }
        },
        { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 100 }
      )

      const result = await adapter.execute('write files', {
        taskId: 'writable-task',
        workingDirectory: process.cwd(),
      })

      assert.equal(result.success, false)
      assert.equal(callCount, 1)
    })
  })

  describe('process lifecycle', () => {
    it('preserves child stdout and stderr when a CLI exits unsuccessfully', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'agent-failure-output-'))
      const script = join(directory, 'failure.cjs')
      writeFileSync(
        script,
        `console.log('partial output'); console.error('specific failure'); process.exit(2);\n`
      )

      try {
        const result = await new ProcessAdapter().execute('run', { sessionId: script })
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
          sessionId: script,
        })
        await new Promise(resolve => setTimeout(resolve, 300))
        adapter.stopByTaskId('tree-task')
        const result = await execution
        assert.equal(result.success, false)
        await new Promise(resolve => setTimeout(resolve, 1600))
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
          sessionId: script,
        })
        assert.equal(result.success, false)
        assert.match(result.error || '', /ETIMEDOUT/)
        await new Promise(resolve => setTimeout(resolve, 1200))
        assert.equal(existsSync(marker), false)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })
  })
})
