import type { AgentAdapter, AgentRuntimeConfig } from '../../types/agent.js'

/** Version of the control-plane contract understood by this release. */
export const PROVIDER_MANIFEST_SCHEMA_VERSION = 1 as const
export const PROVIDER_HARNESS_CONTRACT = 'ai-factory.agent-harness/v1' as const

export type HarnessRole = 'A' | 'B' | 'C'
export type ProviderResultTransport = 'json' | 'jsonl'

/**
 * Declarative capabilities are control-plane facts, not marketing metadata. A provider is
 * selectable only when its manifest satisfies the complete contract for the requested role.
 */
export interface ProviderCapabilityManifest {
  schemaVersion: typeof PROVIDER_MANIFEST_SCHEMA_VERSION
  contract: typeof PROVIDER_HARNESS_CONTRACT
  providerId: string
  displayName: string
  adapterVersion: string
  origin: 'builtin' | 'compiled'
  defaultExecutable: string
  supportedRoles: HarnessRole[]
  activation: {
    /** A registration can never change an existing A/B/C selection. */
    automatic: false
    requiresExplicitConfiguration: true
  }
  capabilities: {
    operations: {
      generatePlan: boolean
      reviewPlan: boolean
      executeDevelopment: boolean
      reviewCode: boolean
    }
    sandbox: {
      readOnly: boolean
      workspaceWrite: boolean
    }
    evidence: {
      resultTransport: ProviderResultTransport
      exactTokenUsage: boolean
      structuredErrors: boolean
    }
    lifecycle: {
      taskScopedCancellation: boolean
      disposableProcess: boolean
    }
    configuration: {
      model: boolean
      reasoningEffort: boolean
      serviceTier: boolean
    }
    probes: {
      executableVersion: boolean
      inference: boolean
    }
  }
}

export type ProviderFactory = (
  role: HarnessRole,
  cliPath: string,
  model?: string,
  runtimeConfig?: AgentRuntimeConfig
) => AgentAdapter

export interface ProviderRegistration {
  manifest: ProviderCapabilityManifest
  factory: ProviderFactory
}

export interface ProviderContractBinding {
  schemaVersion: typeof PROVIDER_MANIFEST_SCHEMA_VERSION
  contract: typeof PROVIDER_HARNESS_CONTRACT
  providerId: string
  adapterVersion: string
  manifestSha256: string
}

export class ProviderContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderContractError'
  }
}

const PROVIDER_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const ADAPTER_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

function requiredRoleCapabilities(
  manifest: ProviderCapabilityManifest,
  role: HarnessRole
): string[] {
  const missing: string[] = []
  const { operations, sandbox, evidence, lifecycle } = manifest.capabilities

  if (!sandbox.readOnly) missing.push('sandbox.readOnly')
  if (!evidence.exactTokenUsage) missing.push('evidence.exactTokenUsage')
  if (!evidence.structuredErrors) missing.push('evidence.structuredErrors')
  if (!lifecycle.taskScopedCancellation) missing.push('lifecycle.taskScopedCancellation')
  if (!lifecycle.disposableProcess) missing.push('lifecycle.disposableProcess')

  if (role === 'A') {
    if (!operations.generatePlan) missing.push('operations.generatePlan')
    if (!operations.executeDevelopment) missing.push('operations.executeDevelopment')
    if (!sandbox.workspaceWrite) missing.push('sandbox.workspaceWrite')
  } else {
    if (!operations.reviewPlan) missing.push('operations.reviewPlan')
    if (!operations.reviewCode) missing.push('operations.reviewCode')
  }

  return missing
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getManifestShapeError(value: unknown): string | null {
  if (!isRecord(value)) return 'Provider manifest must be an object'
  if (!isRecord(value.activation)) return 'Provider manifest activation must be an object'
  if (!isRecord(value.capabilities)) return 'Provider manifest capabilities must be an object'

  const capabilities = value.capabilities
  const booleanGroups: Record<string, string[]> = {
    operations: ['generatePlan', 'reviewPlan', 'executeDevelopment', 'reviewCode'],
    sandbox: ['readOnly', 'workspaceWrite'],
    lifecycle: ['taskScopedCancellation', 'disposableProcess'],
    configuration: ['model', 'reasoningEffort', 'serviceTier'],
    probes: ['executableVersion', 'inference']
  }
  for (const [groupName, keys] of Object.entries(booleanGroups)) {
    const group = capabilities[groupName]
    if (!isRecord(group)) return `Provider manifest capabilities.${groupName} must be an object`
    for (const key of keys) {
      if (typeof group[key] !== 'boolean') {
        return `Provider manifest capabilities.${groupName}.${key} must be boolean`
      }
    }
  }
  if (!isRecord(capabilities.evidence)) {
    return 'Provider manifest capabilities.evidence must be an object'
  }
  if (!['json', 'jsonl'].includes(String(capabilities.evidence.resultTransport))) {
    return 'Provider result transport must be json or jsonl'
  }
  for (const key of ['exactTokenUsage', 'structuredErrors']) {
    if (typeof capabilities.evidence[key] !== 'boolean') {
      return `Provider manifest capabilities.evidence.${key} must be boolean`
    }
  }
  return null
}

export function getManifestValidationError(value: ProviderCapabilityManifest): string | null {
  const shapeError = getManifestShapeError(value)
  if (shapeError) return shapeError
  if (value.schemaVersion !== PROVIDER_MANIFEST_SCHEMA_VERSION) {
    return `Unsupported provider manifest schemaVersion: ${String(value.schemaVersion)}`
  }
  if (value.contract !== PROVIDER_HARNESS_CONTRACT) {
    return `Unsupported provider harness contract: ${String(value.contract)}`
  }
  if (typeof value.providerId !== 'string' || !PROVIDER_ID_PATTERN.test(value.providerId)) {
    return 'providerId must be a lowercase kebab-case identifier of at most 64 characters'
  }
  if (
    typeof value.displayName !== 'string' ||
    !value.displayName.trim() ||
    value.displayName.length > 128
  ) {
    return 'displayName must contain 1-128 characters'
  }
  if (
    typeof value.adapterVersion !== 'string' ||
    !ADAPTER_VERSION_PATTERN.test(value.adapterVersion)
  ) {
    return 'adapterVersion must be a semantic version'
  }
  if (
    typeof value.defaultExecutable !== 'string' ||
    !value.defaultExecutable.trim() ||
    value.defaultExecutable.length > 500
  ) {
    return 'defaultExecutable must contain 1-500 characters'
  }
  if (value.activation.automatic !== false) {
    return 'Provider activation must never be automatic'
  }
  if (value.activation.requiresExplicitConfiguration !== true) {
    return 'Provider selection must require explicit configuration'
  }
  if (!Array.isArray(value.supportedRoles)) return 'supportedRoles must be an array'
  if (value.supportedRoles.length === 0) return 'At least one supported role is required'
  if (!['builtin', 'compiled'].includes(value.origin)) {
    return 'Provider manifest origin must be builtin or compiled'
  }
  if (new Set(value.supportedRoles).size !== value.supportedRoles.length) {
    return 'supportedRoles must not contain duplicates'
  }
  if (value.supportedRoles.some(role => !['A', 'B', 'C'].includes(role))) {
    return 'supportedRoles may contain only A, B, and C'
  }
  for (const role of value.supportedRoles) {
    const missing = requiredRoleCapabilities(value, role)
    if (missing.length > 0) {
      return `Provider ${value.providerId} cannot satisfy role ${role}: ${missing.join(', ')}`
    }
  }
  return null
}

export function getRoleContractError(
  manifest: ProviderCapabilityManifest,
  role: HarnessRole
): string | null {
  if (!manifest.supportedRoles.includes(role)) {
    return `Provider ${manifest.providerId} does not support role ${role}`
  }
  const missing = requiredRoleCapabilities(manifest, role)
  return missing.length > 0
    ? `Provider ${manifest.providerId} cannot satisfy role ${role}: ${missing.join(', ')}`
    : null
}

/** Runtime shape validation prevents a factory from lying about the adapter it returned. */
export function getAdapterContractError(
  adapter: AgentAdapter,
  manifest: ProviderCapabilityManifest,
  role: HarnessRole
): string | null {
  if (adapter.role !== role) return `Adapter returned role ${adapter.role}; expected ${role}`
  if (adapter.provider !== manifest.providerId) {
    return `Adapter returned provider ${String(adapter.provider)}; expected ${manifest.providerId}`
  }

  const requiredMethods: Array<keyof AgentAdapter> = [
    'isAvailable',
    'execute',
    'generatePlan',
    'reviewPlan',
    'executeDevelopment',
    'reviewCode',
    'stopByTaskId'
  ]
  const missing = requiredMethods.filter(method => typeof adapter[method] !== 'function')
  return missing.length > 0
    ? `Adapter ${manifest.providerId} is missing required methods: ${missing.join(', ')}`
    : null
}

export function cloneProviderManifest(
  manifest: ProviderCapabilityManifest
): ProviderCapabilityManifest {
  return structuredClone(manifest)
}
