/**
 * Provider 注册表
 *
 * 解耦角色 → Provider → Adapter 的映射关系。
 * 所有 harness 通过 registry 注册，不再硬编码 switch-case。
 * 扩展新 harness 只需 registerProvider() 一行，不改任何现有文件。
 */

import type { AgentAdapter, AgentRuntimeConfig } from '../../types/agent.js'
import { ClaudeCodeAdapter } from './claude-code-adapter.js'
import { CodexAdapter } from './codex-adapter.js'
import { CodeWhaleAdapter } from './codewhale-adapter.js'
import { logRuntimeWarning } from '../observability/runtime-log.js'
import { writeStructuredLog } from '../observability/structured-logger.js'

/** Harness 可用的角色（仅 A/B/C，不含 human/system） */
type HarnessRole = 'A' | 'B' | 'C'

// ============================================================
// 注册表
// ============================================================

type ProviderFactory = (
  role: HarnessRole,
  cliPath: string,
  model?: string,
  runtimeConfig?: AgentRuntimeConfig
) => AgentAdapter

const registry = new Map<string, ProviderFactory>()

/**
 * 注册 Provider 工厂函数。
 * 内置 provider 在启动时注册；扩展 provider 也必须先在代码中显式注册。
 */
export function registerProvider(name: string, factory: ProviderFactory): void {
  registry.set(name, factory)
  writeStructuredLog({
    eventType: 'agent.provider_registered',
    provider: name
  })
}

/**
 * 根据 provider 名称创建 Adapter 实例。
 * 返回 undefined 表示 provider 未注册。
 */
export function createAdapter(
  provider: string,
  role: HarnessRole,
  cliPath: string,
  model?: string,
  runtimeConfig?: AgentRuntimeConfig
): AgentAdapter | undefined {
  const factory = registry.get(provider)
  if (!factory) {
    logRuntimeWarning({
      eventType: 'agent.provider_unknown'
    })
    return undefined
  }
  return factory(role, cliPath, model, runtimeConfig)
}

/** 获取所有已注册的 provider 名称 */
export function getRegisteredProviders(): string[] {
  return [...registry.keys()]
}

// ============================================================
// 内置 Provider 注册（启动时调用一次）
// ============================================================

export function registerBuiltinProviders(): void {
  registerProvider(
    'claude-code',
    (role, cliPath, model) => new ClaudeCodeAdapter(role, cliPath, model)
  )
  registerProvider(
    'codex',
    (role, cliPath, model, runtimeConfig) => new CodexAdapter(role, cliPath, model, runtimeConfig)
  )
  registerProvider(
    'codewhale',
    (role, cliPath, model) => new CodeWhaleAdapter(role, cliPath, model)
  )
}
