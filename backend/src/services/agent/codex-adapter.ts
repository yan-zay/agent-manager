/**
 * Codex 适配器
 *
 * 通过 Codex CLI 调用（使用 exec 子命令 + stdin 传递 prompt）
 */

import type { AgentRole } from '../../types/session.js'
import { BaseAgentAdapter } from './base-adapter.js'
import type {
  AgentExecuteOptions,
  AgentResult,
  AgentRuntimeConfig
} from '../../types/agent.js'

// ============================================================
// Codex 适配器
// ============================================================

export class CodexAdapter extends BaseAgentAdapter {
  readonly role: AgentRole
  readonly name = 'Codex'
  readonly provider = 'codex' as const
  readonly reasoningEffort?: string
  readonly serviceTier?: string

  constructor(
    role: AgentRole,
    cliPath: string = 'codex',
    model?: string,
    runtimeConfig: AgentRuntimeConfig = {}
  ) {
    super(cliPath, model)
    this.role = role
    this.reasoningEffort = runtimeConfig.reasoningEffort
    this.serviceTier = runtimeConfig.serviceTier
  }

  /**
   * 执行提示
   */
  protected async executePrompt(
    prompt: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    const promptFile = this.writeTempFile('codex-prompt', prompt)

    // 根据平台生成不同的脚本
    const isWin = process.platform === 'win32'
    const args = ['exec', '--json', '--ephemeral']
    if (this.model) args.push('--model', this.model)
    if (this.reasoningEffort) {
      args.push(
        '--config',
        `model_reasoning_effort=${JSON.stringify(this.reasoningEffort)}`
      )
    }
    if (this.serviceTier) {
      // `fast` was the original user-facing alias; current Codex requests it as `priority`.
      const serviceTier =
        this.serviceTier === 'fast' ? 'priority' : this.serviceTier
      args.push('--config', `service_tier=${JSON.stringify(serviceTier)}`)
    }
    args.push('--sandbox', options?.readOnly ? 'read-only' : 'workspace-write')
    args.push('-')
    let script: string

    if (isWin) {
      script = [
        `$prompt = Get-Content -LiteralPath ${this.powerShellQuote(promptFile)} -Raw -Encoding UTF8`,
        `$prompt | & ${this.powerShellQuote(this.cliPath)} ${args.map((arg) => this.powerShellQuote(arg)).join(' ')}`
      ].join('\n')
    } else {
      script = `cat ${this.unixShellQuote(promptFile)} | ${this.unixShellQuote(this.cliPath)} ${args.map((arg) => this.unixShellQuote(arg)).join(' ')}`
    }

    let result: AgentResult
    try {
      result = await this.executePowerShell(script, options, {
        needsProviderCredentials: true
      })
    } finally {
      this.cleanupFiles(promptFile)
    }

    const parsed = this.extractOutputAndUsage(result.content)
    if (parsed.errors.length > 0) {
      return {
        ...result,
        success: false,
        content: '',
        error: parsed.errors.join('\n'),
        data: parsed.data,
        usage: parsed.usage
      }
    }
    if (result.success && !parsed.content) {
      return {
        ...result,
        success: false,
        content: '',
        error: 'Codex completed without a final agent message',
        data: parsed.data,
        usage: parsed.usage
      }
    }

    return {
      ...result,
      content: result.success ? parsed.content : '',
      error: result.success
        ? undefined
        : result.error || 'Codex execution failed',
      data: parsed.data,
      usage: parsed.usage
    }
  }

  /**
   * 提取 Codex 的实际输出和 token 使用量
   */
  private extractOutputAndUsage(stdout: string): {
    content: string
    usage?: { inputTokens: number; outputTokens: number }
    errors: string[]
    data?: Record<string, unknown>
  } {
    const messages: string[] = []
    const errors = new Set<string>()
    let usage: { inputTokens: number; outputTokens: number } | undefined
    let threadId: string | undefined
    let parsedEvent = false

    for (const line of stdout.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const event = JSON.parse(line) as {
          type?: string
          thread_id?: string
          message?: unknown
          error?: unknown
          item?: { type?: string; text?: unknown }
          usage?: { input_tokens?: unknown; output_tokens?: unknown }
        }
        parsedEvent = true
        if (
          event.type === 'thread.started' &&
          typeof event.thread_id === 'string'
        ) {
          threadId = event.thread_id
        }
        if (
          event.type === 'item.completed' &&
          event.item?.type === 'agent_message' &&
          typeof event.item.text === 'string'
        ) {
          messages.push(event.item.text)
        }
        if (event.type === 'turn.completed' && event.usage) {
          const inputTokens = Number(event.usage.input_tokens)
          const outputTokens = Number(event.usage.output_tokens)
          if (Number.isFinite(inputTokens) && Number.isFinite(outputTokens)) {
            usage = { inputTokens, outputTokens }
          }
        }
        if (event.type === 'error' || event.type === 'turn.failed') {
          const detail = this.stringifyCodexError(event.error ?? event.message)
          if (detail) errors.add(detail)
        }
      } catch {
        // JSON mode should emit one object per line. Unparseable lines are ignored and handled
        // by the missing-final-message guard so CLI diagnostics cannot masquerade as a review.
      }
    }

    return {
      content: messages.at(-1)?.trim() || (parsedEvent ? '' : stdout.trim()),
      usage,
      errors: [...errors],
      data: threadId ? { threadId } : undefined
    }
  }

  private stringifyCodexError(value: unknown): string | undefined {
    if (typeof value === 'string') return value
    if (!value) return undefined
    if (typeof value === 'object' && 'message' in value) {
      return String((value as { message: unknown }).message)
    }
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
}
