/**
 * Claude Code 适配器
 *
 * 通过 Claude Code CLI 调用
 * 支持会话连续性，使用 --continue 参数保持对话上下文
 */

import type { AgentRole } from '../../types/session.js'
import { BaseAgentAdapter } from './base-adapter.js'
import type { AgentExecuteOptions, AgentResult } from '../../types/agent.js'

// ============================================================
// Claude Code 适配器
// ============================================================

export class ClaudeCodeAdapter extends BaseAgentAdapter {
  readonly role: AgentRole
  readonly name = 'Claude Code'
  readonly provider = 'claude-code' as const

  // 会话 ID 存储，用于保持对话连续性
  private sessionIds: Map<string, string> = new Map()

  constructor(role: AgentRole, cliPath: string = 'claude', model?: string) {
    super(cliPath, model)
    this.role = role
  }

  /**
   * 执行提示
   */
  protected async executePrompt(
    prompt: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    const tmpFile = this.writeTempFile('claude-prompt', prompt)
    const mcpConfigFile = this.writeTempFile('claude-mcp', '{"mcpServers":{}}')

    // 构建命令参数
    const args = [
      '-p',
      '--output-format',
      'json',
      '--max-turns',
      String(options?.maxTurns ?? 50),
      // Agent runs must be reproducible and must not start unrelated user-level MCP servers.
      '--strict-mcp-config',
      '--mcp-config',
      mcpConfigFile,
      '--no-chrome'
    ]
    if (this.model) args.push('--model', this.model)
    if (options?.readOnly) {
      args.push(
        '--permission-mode',
        'dontAsk',
        '--tools',
        'Read,Glob,Grep',
        '--no-session-persistence'
      )
    } else {
      args.push('--permission-mode', 'auto')
    }

    // 如果有 sessionId，使用 --resume 参数保持会话连续性
    const sessionId = options?.sessionId
    if (!options?.readOnly && sessionId && this.sessionIds.has(sessionId)) {
      const existingSessionId = this.sessionIds.get(sessionId)
      if (existingSessionId) {
        args.push('--resume', existingSessionId)
      }
    }

    // 获取工作目录（项目路径）
    const workingDir = options?.workingDirectory || process.cwd()

    // 根据平台生成不同的脚本
    const isWin = process.platform === 'win32'
    let script: string

    if (isWin) {
      // Windows PowerShell 脚本
      script = [
        `Set-Location -LiteralPath ${this.powerShellQuote(workingDir)}`,
        `$prompt = Get-Content -LiteralPath ${this.powerShellQuote(tmpFile)} -Raw -Encoding UTF8`,
        `$prompt | & ${this.powerShellQuote(this.cliPath)} ${args.map((a) => this.powerShellQuote(a)).join(' ')}`
      ].join('\n')
    } else {
      // Unix bash 脚本
      const argsStr = args.map((a) => this.unixShellQuote(a)).join(' ')
      script = [
        `cd ${this.unixShellQuote(workingDir)}`,
        `cat ${this.unixShellQuote(tmpFile)} | ${this.unixShellQuote(this.cliPath)} ${argsStr}`
      ].join('\n')
    }

    let result: AgentResult
    try {
      result = await this.executePowerShell(script, options, {
        needsProviderCredentials: true
      })
    } finally {
      this.cleanupFiles(tmpFile, mcpConfigFile)
    }

    // Claude emits a structured result even for many non-zero exits. Parse both success and
    // failure output so max-turn, permission, and provider errors are not reduced to exit code 1.
    if (result.content) {
      const trimmed = result.content.trim().replace(/^\uFEFF/, '')
      const firstBrace = trimmed.indexOf('{')
      const lastBrace = trimmed.lastIndexOf('}')
      const candidates = [trimmed]
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        candidates.push(trimmed.slice(firstBrace, lastBrace + 1))
      }

      for (const candidate of [...new Set(candidates)]) {
        try {
          const parsed = JSON.parse(candidate)
          if (parsed.type === 'result' && parsed.result) {
            // 保存会话 ID 以便后续使用
            if (!options?.readOnly && sessionId && parsed.session_id) {
              this.sessionIds.set(sessionId, parsed.session_id)
            }

            const parsedSuccess = result.success && parsed.is_error !== true
            const structuredError = parsedSuccess
              ? undefined
              : [
                  parsed.subtype && parsed.subtype !== 'success'
                    ? `Claude Code ${String(parsed.subtype)}`
                    : undefined,
                  typeof parsed.result === 'string' ? parsed.result : undefined,
                  result.error
                ]
                  .filter(Boolean)
                  .join(': ')

            return {
              ...result,
              success: parsedSuccess,
              content: parsed.result,
              error: structuredError,
              data: parsed,
              usage: parsed.usage
                ? {
                    inputTokens:
                      Number(parsed.usage.input_tokens || 0) +
                      Number(parsed.usage.cache_creation_input_tokens || 0) +
                      Number(parsed.usage.cache_read_input_tokens || 0),
                    outputTokens: Number(parsed.usage.output_tokens || 0)
                  }
                : undefined
            }
          }
        } catch {
          // Try the next candidate. Claude can prefix a JSON result with a CLI warning.
        }
      }
    }

    // Claude CLI occasionally exits 1 without stdout or stderr after a read-only model call.
    // Read-only requests are side-effect free, so let the base adapter retry this transport-like
    // failure. Writable development calls must keep the original non-retryable result.
    if (
      options?.readOnly &&
      !result.success &&
      /^Command exited with code 1$/i.test(result.error || '')
    ) {
      return {
        ...result,
        error:
          'ECONNRESET: Claude Code exited with code 1 without structured diagnostics'
      }
    }

    return result
  }

  /**
   * 清除会话 ID
   */
  clearSession(sessionId: string): void {
    this.sessionIds.delete(sessionId)
  }

  /**
   * 清除所有会话 ID
   */
  clearAllSessions(): void {
    this.sessionIds.clear()
  }
}
