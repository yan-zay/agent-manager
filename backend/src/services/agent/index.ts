/**
 * Agent 适配器模块导出
 */

export { BaseAgentAdapter } from './base-adapter.js'
export { ClaudeCodeAdapter } from './claude-code-adapter.js'
export { CodexAdapter } from './codex-adapter.js'
export { CodeWhaleAdapter } from './codewhale-adapter.js'
export {
  createAdapter,
  getKnownProviderManifest,
  getProviderCandidateAssessments,
  getProviderContractBinding,
  getProviderDefaultExecutable,
  getProviderRoleContractError,
  getProviderSelectionContractError,
  getRegisteredProviderManifests,
  registerBuiltinProviders,
  registerProvider
} from './provider-registry.js'
export type {
  HarnessRole,
  ProviderCapabilityManifest,
  ProviderContractBinding,
  ProviderFactory
} from './provider-contract.js'
