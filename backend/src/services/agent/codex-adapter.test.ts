import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentExecuteOptions, AgentResult } from '../../types/agent.js'
import { CodexAdapter } from './codex-adapter.js'
import { CodeWhaleAdapter } from './codewhale-adapter.js'
import { ClaudeCodeAdapter } from './claude-code-adapter.js'

class TestClaudeCodeAdapter extends ClaudeCodeAdapter {
  scripts: string[] = []
  result: AgentResult = {
    success: true,
    content: JSON.stringify({
      type: 'result',
      result: 'done',
      session_id: 'claude-session-1',
      usage: {
        input_tokens: 10,
        cache_creation_input_tokens: 3,
        cache_read_input_tokens: 7,
        output_tokens: 4
      }
    }),
    duration: 1
  }

  protected override async executePowerShell(
    script: string,
    _options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    this.scripts.push(script)
    return this.result
  }

  run(prompt: string, options?: AgentExecuteOptions) {
    return this.executePrompt(prompt, options)
  }
}

class TestCodexAdapter extends CodexAdapter {
  lastScript = ''
  result: AgentResult = {
    success: true,
    content: [
      JSON.stringify({ type: 'thread.started', thread_id: 'thread-1' }),
      JSON.stringify({ type: 'turn.started' }),
      JSON.stringify({
        type: 'item.completed',
        item: { type: 'agent_message', text: 'review complete' }
      }),
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 80, cached_input_tokens: 20, output_tokens: 20 }
      })
    ].join('\n'),
    duration: 1
  }

  protected override async executePowerShell(
    script: string,
    _options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    this.lastScript = script
    return this.result
  }

  run(prompt: string, options?: AgentExecuteOptions) {
    return this.executePrompt(prompt, options)
  }
}

class TestCodeWhaleAdapter extends CodeWhaleAdapter {
  lastScript = ''
  promptArguments: string[] = []
  result: AgentResult = {
    success: true,
    content: [
      `${String.fromCharCode(27)}]0;CodeWhale${String.fromCharCode(7)}${JSON.stringify({ type: 'content', content: 'review ' })}`,
      JSON.stringify({ type: 'content', content: 'complete' }),
      JSON.stringify({
        type: 'metadata',
        meta: {
          model: 'deepseek-v4-pro',
          input_tokens: 120,
          output_tokens: 30,
          session_id: 'whale-session-1',
          status: 'completed'
        }
      }),
      JSON.stringify({ type: 'done' })
    ].join('\n'),
    duration: 1
  }

  protected override writeTempFile(prefix: string, content: string): string {
    this.promptArguments.push(content)
    return super.writeTempFile(prefix, content)
  }

  protected override async executePowerShell(
    script: string,
    _options?: AgentExecuteOptions
  ): Promise<AgentResult> {
    this.lastScript = script
    return this.result
  }

  run(prompt: string, options?: AgentExecuteOptions) {
    return this.executePrompt(prompt, options)
  }
}

describe('ClaudeCodeAdapter session safety', () => {
  it('keeps planning read-only and never resumes a non-persistent session', async () => {
    const adapter = new TestClaudeCodeAdapter('A', 'claude', 'plan-model')
    const options = { sessionId: 'task-1', readOnly: true }

    await adapter.run('plan one', options)
    await adapter.run('plan two', options)

    assert.equal(adapter.scripts.length, 2)
    for (const script of adapter.scripts) {
      assert.match(script, /--permission-mode[^\n]*'dontAsk'/)
      assert.doesNotMatch(script, /--permission-mode[^\n]*'plan'/)
      assert.match(script, /--tools[^\n]*Read,Glob,Grep/)
      assert.match(script, /--no-session-persistence/)
      assert.match(script, /--strict-mcp-config/)
      assert.match(script, /--mcp-config/)
      assert.match(script, /claude-mcp/)
      assert.match(script, /--no-chrome/)
      assert.doesNotMatch(script, /--resume/)
    }
  })

  it('honors an explicit max-turn limit', async () => {
    const adapter = new TestClaudeCodeAdapter('A', 'claude')
    await adapter.run('bounded task', { readOnly: true, maxTurns: 7 })
    assert.match(adapter.scripts[0], /--max-turns[^\n]*'7'/)
  })

  it('counts Claude cache tokens in input usage', async () => {
    const result = await new TestClaudeCodeAdapter('A', 'claude').run('usage', {
      readOnly: true
    })
    assert.deepEqual(result.usage, { inputTokens: 20, outputTokens: 4 })
  })

  it('resumes only persistent development sessions', async () => {
    const adapter = new TestClaudeCodeAdapter('A', 'claude')
    const options = { sessionId: 'task-2', readOnly: false }

    await adapter.run('develop one', options)
    await adapter.run('develop two', options)

    assert.match(adapter.scripts[0], /--permission-mode[^\n]*'auto'/)
    assert.doesNotMatch(adapter.scripts[0], /--resume/)
    assert.match(adapter.scripts[1], /--resume/)
    assert.match(adapter.scripts[1], /claude-session-1/)
  })

  it('surfaces structured details from a non-zero Claude result', async () => {
    const adapter = new TestClaudeCodeAdapter('A', 'claude')
    adapter.result = {
      success: false,
      content: JSON.stringify({
        type: 'result',
        subtype: 'error_max_turns',
        is_error: true,
        result: 'Reached the configured turn limit',
        terminal_reason: 'max_turns'
      }),
      error: 'Command exited with code 1',
      duration: 1
    }

    const result = await adapter.run('plan', { readOnly: true })
    assert.equal(result.success, false)
    assert.equal(result.content, 'Reached the configured turn limit')
    assert.match(result.error || '', /error_max_turns/)
    assert.deepEqual(result.data, {
      type: 'result',
      subtype: 'error_max_turns',
      is_error: true,
      result: 'Reached the configured turn limit',
      terminal_reason: 'max_turns'
    })
  })

  it('marks an unstructured code-1 exit retryable only for read-only calls', async () => {
    const adapter = new TestClaudeCodeAdapter('A', 'claude')
    adapter.result = {
      success: false,
      content: 'partial unstructured output',
      error: 'Command exited with code 1',
      duration: 1
    }

    const readOnly = await adapter.run('plan', { readOnly: true })
    const writable = await adapter.run('develop', { readOnly: false })

    assert.match(readOnly.error || '', /ECONNRESET/)
    assert.equal(writable.error, 'Command exited with code 1')
  })

  it('parses a structured Claude failure after a CLI warning prefix', async () => {
    const adapter = new TestClaudeCodeAdapter('A', 'claude')
    adapter.result = {
      success: false,
      content:
        'warning: transient CLI notice\n' +
        JSON.stringify({
          type: 'result',
          subtype: 'error_max_turns',
          is_error: true,
          result: 'Reached the turn limit'
        }),
      error: 'Command exited with code 1',
      duration: 1
    }

    const result = await adapter.run('plan', { readOnly: true })

    assert.match(result.error || '', /error_max_turns/)
    assert.equal(result.content, 'Reached the turn limit')
  })
})

describe('CodexAdapter production command and output', () => {
  it('places model and read-only flags before the stdin marker', async () => {
    const adapter = new TestCodexAdapter('B', 'codex', 'gpt-5.6-sol', {
      reasoningEffort: 'medium',
      serviceTier: 'default'
    })
    const result = await adapter.run('review', { readOnly: true })

    assert.match(adapter.lastScript, /exec/)
    assert.match(adapter.lastScript, /--model/)
    assert.match(adapter.lastScript, /gpt-5\.6-sol/)
    assert.match(adapter.lastScript, /model_reasoning_effort="medium"/)
    assert.match(adapter.lastScript, /service_tier="default"/)
    assert.match(adapter.lastScript, /--sandbox/)
    assert.match(adapter.lastScript, /read-only/)
    assert.match(adapter.lastScript, /--ephemeral/)
    assert.match(adapter.lastScript, /--json/)
    const stdinMarker = Math.max(
      adapter.lastScript.lastIndexOf("'-'"),
      adapter.lastScript.lastIndexOf('"-"')
    )
    assert.ok(stdinMarker > 0)
    assert.ok(adapter.lastScript.indexOf('--model') < stdinMarker)
    assert.ok(adapter.lastScript.indexOf('model_reasoning_effort') < stdinMarker)
    assert.ok(adapter.lastScript.indexOf('service_tier') < stdinMarker)
    assert.equal(result.content, 'review complete')
    assert.deepEqual(result.usage, { inputTokens: 80, outputTokens: 20 })
    assert.deepEqual(result.data, { threadId: 'thread-1' })
  })

  it('maps the legacy fast alias to the current priority service tier', async () => {
    const adapter = new TestCodexAdapter('B', 'codex', undefined, {
      serviceTier: 'fast'
    })
    await adapter.run('review', { readOnly: true })

    assert.match(adapter.lastScript, /service_tier="priority"/)
    assert.doesNotMatch(adapter.lastScript, /service_tier="fast"/)
  })

  it('uses an explicit writable sandbox without persisting sessions for development', async () => {
    const adapter = new TestCodexAdapter('A', 'codex')
    await adapter.run('implement', { readOnly: false })

    assert.match(adapter.lastScript, /workspace-write/)
    assert.match(adapter.lastScript, /--ephemeral/)
    assert.doesNotMatch(adapter.lastScript, /read-only/)
  })

  it('surfaces structured CLI failures instead of treating JSON events as review text', async () => {
    const adapter = new TestCodexAdapter('B', 'codex')
    adapter.result = {
      success: false,
      content: [
        JSON.stringify({ type: 'thread.started', thread_id: 'thread-failed' }),
        JSON.stringify({
          type: 'error',
          message: 'model requires a newer CLI'
        }),
        JSON.stringify({
          type: 'turn.failed',
          error: { message: 'request rejected' }
        })
      ].join('\n'),
      error: 'codex exited with code 1',
      duration: 1
    }

    const result = await adapter.run('review', { readOnly: true })
    assert.equal(result.success, false)
    assert.equal(result.content, '')
    assert.match(result.error || '', /model requires a newer CLI/)
    assert.match(result.error || '', /request rejected/)
    assert.doesNotMatch(result.error || '', /exited with code 1/)
  })

  it('deduplicates structured failures and rejects a final message from a failed turn', async () => {
    const adapter = new TestCodexAdapter('B', 'codex')
    adapter.result = {
      success: true,
      content: [
        JSON.stringify({
          type: 'error',
          error: { message: 'model is unavailable' }
        }),
        JSON.stringify({
          type: 'error',
          error: { message: 'model is unavailable' }
        }),
        JSON.stringify({
          type: 'item.completed',
          item: { type: 'agent_message', text: 'stale response' }
        })
      ].join('\n'),
      duration: 1
    }

    const result = await adapter.run('review', { readOnly: true })
    assert.equal(result.success, false)
    assert.equal(result.content, '')
    assert.equal(result.error, 'model is unavailable')
  })
})

describe('CodeWhaleAdapter production command', () => {
  it('passes the real prompt as an argument and parses stream JSON with exact usage', async () => {
    const adapter = new TestCodeWhaleAdapter('C', 'codewhale', 'deepseek-v4-pro')
    const result = await adapter.run('review', { readOnly: true })

    assert.match(adapter.lastScript, /--model/)
    assert.match(adapter.lastScript, /deepseek-v4-pro/)
    assert.match(adapter.lastScript, /--sandbox-mode/)
    assert.match(adapter.lastScript, /read-only/)
    assert.match(adapter.lastScript, /--auto/)
    assert.match(adapter.lastScript, /--output-format/)
    assert.match(adapter.lastScript, /stream-json/)
    assert.match(adapter.lastScript, /\$prompt/)
    assert.doesNotMatch(adapter.lastScript, /\$prompt\s*\|/)
    assert.equal(adapter.promptArguments.at(-1), 'review')
    assert.equal(result.content, 'review complete')
    assert.deepEqual(result.usage, { inputTokens: 120, outputTokens: 30 })
    assert.deepEqual(result.data, {
      model: 'deepseek-v4-pro',
      sessionId: 'whale-session-1',
      status: 'completed'
    })
  })

  it('enables tool-backed auto mode for a development invocation', async () => {
    const adapter = new TestCodeWhaleAdapter('A', 'codewhale')
    await adapter.run('implement', { readOnly: false })
    assert.match(adapter.lastScript, /--auto/)
    assert.match(adapter.lastScript, /workspace-write/)
  })

  it('uses a cleaned .git prompt file for requests above the Windows argument limit', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'codewhale-long-prompt-'))
    mkdirSync(join(directory, '.git'))
    try {
      const adapter = new TestCodeWhaleAdapter('C', 'codewhale')
      const result = await adapter.run('x'.repeat(12_001), {
        readOnly: true,
        workingDirectory: directory
      })

      assert.equal(result.success, true)
      assert.match(adapter.promptArguments.at(-1) || '', /\.git[\\/]ai-factory-prompts/)
      assert.doesNotMatch(adapter.promptArguments.at(-1) || '', /x{100}/)
      assert.equal(existsSync(join(directory, '.git', 'ai-factory-prompts')), false)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('rejects structured failures and empty successful streams', async () => {
    const adapter = new TestCodeWhaleAdapter('C', 'codewhale')
    adapter.result = {
      success: true,
      content: [
        JSON.stringify({
          type: 'error',
          error: { message: 'provider rejected request' }
        }),
        JSON.stringify({ type: 'metadata', meta: { status: 'failed' } })
      ].join('\n'),
      duration: 1
    }
    const failed = await adapter.run('review', { readOnly: true })
    assert.equal(failed.success, false)
    assert.equal(failed.error, 'provider rejected request')

    adapter.result = {
      success: true,
      content: JSON.stringify({
        type: 'metadata',
        meta: { status: 'completed' }
      }),
      duration: 1
    }
    const empty = await adapter.run('review', { readOnly: true })
    assert.equal(empty.success, false)
    assert.match(empty.error || '', /without a final agent message/)
  })

  it('marks stream transport failures retryable only for read-only calls', async () => {
    const failure = JSON.stringify({
      type: 'error',
      error: 'Provider stream connection dropped: error decoding response body'
    })
    const readOnly = new TestCodeWhaleAdapter('C', 'codewhale')
    readOnly.result = { success: true, content: failure, duration: 1 }
    const reviewResult = await readOnly.run('review', { readOnly: true })
    assert.match(reviewResult.error || '', /^ECONNRESET:/)

    const writable = new TestCodeWhaleAdapter('C', 'codewhale')
    writable.result = { success: true, content: failure, duration: 1 }
    const developmentResult = await writable.run('develop', {
      readOnly: false
    })
    assert.doesNotMatch(developmentResult.error || '', /^ECONNRESET:/)
  })
})
