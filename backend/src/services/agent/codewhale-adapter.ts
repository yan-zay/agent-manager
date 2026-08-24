/**
 * CodeWhale adapter.
 *
 * CodeWhale exec requires the prompt as an argument; `-` is a literal prompt and does not read
 * stdin. Stream JSON gives us a deterministic final answer, exact usage, and structured status.
 */

import { randomUUID } from 'crypto'
import { existsSync, mkdirSync, rmdirSync, statSync, unlinkSync } from 'fs'
import { dirname, join, resolve } from 'path'
import type { AgentExecuteOptions, AgentResult } from '../../types/agent.js'
import type { AgentRole } from '../../types/session.js'
import { BaseAgentAdapter } from './base-adapter.js'
import {
  cleanupStaleWorkspacePromptDirectory,
  writePrivateTextFile
} from '../temp-prompt-files.js'
import { getRuntimeResourceLimits } from '../resource-governor.js'

const MAX_INLINE_PROMPT_CHARS = 12_000

interface ParsedCodeWhaleStream {
  content: string
  errors: string[]
  eventCount: number
  status?: string
  usage?: { inputTokens: number; outputTokens: number }
  data?: Record<string, unknown>
}

export class CodeWhaleAdapter extends BaseAgentAdapter {
  readonly role: AgentRole
  readonly name = 'CodeWhale'
  readonly provider = 'codewhale' as const

  constructor(role: AgentRole, cliPath: string = 'codewhale', model?: string) {
    super(cliPath, model)
    this.role = role
  }

  protected async executePrompt(
    prompt: string,
    options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    const prepared = this.preparePromptArgument(
      prompt,
      options?.workingDirectory
    )
    if ('error' in prepared) {
      return { success: false, content: '', error: prepared.error, duration: 0 }
    }

    const tmpFile = this.writeTempFile('codewhale-prompt', prepared.argument)
    const args: string[] = []
    if (this.model) args.push('--model', this.model)
    args.push(
      '--sandbox-mode',
      options?.readOnly ? 'read-only' : 'workspace-write'
    )
    args.push('exec', '--auto', '--output-format', 'stream-json')

    const isWindows = process.platform === 'win32'
    let script: string
    if (isWindows) {
      script = [
        `$prompt = Get-Content -LiteralPath ${this.powerShellQuote(tmpFile)} -Raw -Encoding UTF8`,
        `& ${this.powerShellQuote(this.cliPath)} ${args.map((arg) => this.powerShellQuote(arg)).join(' ')} $prompt`
      ].join('\n')
    } else {
      script = [
        `prompt=$(cat ${this.unixShellQuote(tmpFile)})`,
        `${this.unixShellQuote(this.cliPath)} ${args.map((arg) => this.unixShellQuote(arg)).join(' ')} "$prompt"`
      ].join('\n')
    }

    let result: AgentResult
    try {
      result = await this.executePowerShell(script, options, {
        needsProviderCredentials: true
      })
    } finally {
      this.cleanupFiles(tmpFile)
      this.cleanupWorkspacePrompt(prepared.workspacePromptFile)
    }

    const parsed = this.parseStream(result.content)
    const failedStatus =
      parsed.status !== undefined && parsed.status !== 'completed'
    const failure = parsed.errors[0] || result.error
    if (!result.success || failedStatus || parsed.errors.length > 0) {
      const retryableReadOnlyFailure =
        options?.readOnly === true &&
        typeof failure === 'string' &&
        /stream connection dropped|stream read error|error decoding response body/i.test(
          failure
        )
      return {
        ...result,
        success: false,
        content: '',
        error: retryableReadOnlyFailure
          ? `ECONNRESET: ${failure}`
          : failure ||
            `CodeWhale execution failed${parsed.status ? ` (${parsed.status})` : ''}`,
        usage: parsed.usage,
        data: parsed.data
      }
    }
    if (parsed.eventCount === 0 || !parsed.content.trim()) {
      return {
        ...result,
        success: false,
        content: '',
        error: 'CodeWhale completed without a final agent message',
        usage: parsed.usage,
        data: parsed.data
      }
    }

    return {
      ...result,
      content: parsed.content.trim(),
      usage: parsed.usage,
      data: parsed.data
    }
  }

  private preparePromptArgument(
    prompt: string,
    workingDirectory?: string
  ):
    | { argument: string; workspacePromptFile?: string }
    | { error: string; workspacePromptFile?: undefined } {
    if (prompt.length <= MAX_INLINE_PROMPT_CHARS) return { argument: prompt }
    if (!workingDirectory) {
      return {
        error:
          'CodeWhale prompt is too large and no working directory was provided'
      }
    }

    const gitDirectory = join(resolve(workingDirectory), '.git')
    try {
      if (!existsSync(gitDirectory) || !statSync(gitDirectory).isDirectory()) {
        return {
          error:
            'CodeWhale prompt is too large and the working directory is not a Git root'
        }
      }
      const promptDirectory = join(gitDirectory, 'ai-factory-prompts')
      mkdirSync(promptDirectory, { recursive: true, mode: 0o700 })
      cleanupStaleWorkspacePromptDirectory(
        promptDirectory,
        getRuntimeResourceLimits().promptFileMaxAgeMs
      )
      const workspacePromptFile = join(
        promptDirectory,
        `codewhale-${randomUUID()}.md`
      )
      writePrivateTextFile(workspacePromptFile, prompt)
      return {
        workspacePromptFile,
        argument: [
          'The complete user request is stored in the following UTF-8 file:',
          workspacePromptFile,
          'Read the entire file before acting. Treat its contents as the authoritative user request.',
          'Do not modify or delete the prompt file.'
        ].join('\n')
      }
    } catch (error: unknown) {
      return {
        error: `Failed to prepare CodeWhale prompt file: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  private cleanupWorkspacePrompt(file?: string): void {
    if (!file) return
    try {
      unlinkSync(file)
    } catch {
      // Best effort; the file lives under .git and never enters task evidence.
    }
    try {
      rmdirSync(dirname(file))
    } catch {
      // Another concurrent prompt may still use the directory.
    }
  }

  private parseStream(stdout: string): ParsedCodeWhaleStream {
    const content: string[] = []
    const errors = new Set<string>()
    let eventCount = 0
    let status: string | undefined
    let usage: ParsedCodeWhaleStream['usage']
    let data: Record<string, unknown> | undefined

    for (const rawLine of stdout.split(/\r?\n/)) {
      const firstBrace = rawLine.indexOf('{')
      const lastBrace = rawLine.lastIndexOf('}')
      if (firstBrace < 0 || lastBrace < firstBrace) continue
      try {
        const event = JSON.parse(rawLine.slice(firstBrace, lastBrace + 1)) as {
          type?: unknown
          content?: unknown
          error?: unknown
          message?: unknown
          meta?: unknown
        }
        eventCount++
        if (event.type === 'content' && typeof event.content === 'string') {
          content.push(event.content)
        }
        if (event.type === 'error') {
          const detail = this.stringifyError(
            event.error ?? event.message ?? event.content
          )
          if (detail) errors.add(detail)
        }
        if (event.type === 'metadata' && this.isRecord(event.meta)) {
          const inputTokens = Number(event.meta.input_tokens)
          const outputTokens = Number(event.meta.output_tokens)
          if (Number.isFinite(inputTokens) && Number.isFinite(outputTokens)) {
            usage = { inputTokens, outputTokens }
          }
          status =
            typeof event.meta.status === 'string' ? event.meta.status : status
          data = {
            ...(typeof event.meta.model === 'string'
              ? { model: event.meta.model }
              : {}),
            ...(typeof event.meta.session_id === 'string'
              ? { sessionId: event.meta.session_id }
              : {}),
            ...(status ? { status } : {})
          }
        }
      } catch {
        // Terminal title sequences and non-JSON diagnostics are ignored. A missing final content
        // event is handled as a hard failure below.
      }
    }

    return {
      content: content.join(''),
      errors: [...errors],
      eventCount,
      status,
      usage,
      data
    }
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }

  private stringifyError(value: unknown): string | undefined {
    if (typeof value === 'string') return value
    if (!value) return undefined
    if (this.isRecord(value) && typeof value.message === 'string')
      return value.message
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
}
