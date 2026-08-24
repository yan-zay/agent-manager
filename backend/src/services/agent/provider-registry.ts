/**
 * Compiled Agent Harness registry.
 *
 * Registration only makes an adapter selectable. It never changes A/B/C configuration and there
 * is intentionally no filesystem, package, or HTTP plugin loader in this module.
 */

import { createHash } from 'node:crypto'
import type { AgentAdapter, AgentRuntimeConfig } from '../../types/agent.js'
import { logRuntimeWarning } from '../observability/runtime-log.js'
import { writeStructuredLog } from '../observability/structured-logger.js'
import { ClaudeCodeAdapter } from './claude-code-adapter.js'
import { CodexAdapter } from './codex-adapter.js'
import { CodeWhaleAdapter } from './codewhale-adapter.js'
import {
  PROVIDER_HARNESS_CONTRACT,
  PROVIDER_MANIFEST_SCHEMA_VERSION,
  ProviderContractError,
  cloneProviderManifest,
  getAdapterContractError,
  getManifestValidationError,
  getRoleContractError,
  type HarnessRole,
  type ProviderCapabilityManifest,
  type ProviderContractBinding,
  type ProviderFactory,
  type ProviderRegistration
} from './provider-contract.js'

const ALL_ROLES: HarnessRole[] = ['A', 'B', 'C']

function builtinManifest(
  input: Pick<
    ProviderCapabilityManifest,
    'providerId' | 'displayName' | 'defaultExecutable'
  > & {
    resultTransport: ProviderCapabilityManifest['capabilities']['evidence']['resultTransport']
    reasoningEffort: boolean
    serviceTier: boolean
  }
): ProviderCapabilityManifest {
  return {
    schemaVersion: PROVIDER_MANIFEST_SCHEMA_VERSION,
    contract: PROVIDER_HARNESS_CONTRACT,
    providerId: input.providerId,
    displayName: input.displayName,
    adapterVersion: '1.0.0',
    origin: 'builtin',
    defaultExecutable: input.defaultExecutable,
    supportedRoles: [...ALL_ROLES],
    activation: {
      automatic: false,
      requiresExplicitConfiguration: true
    },
    capabilities: {
      operations: {
        generatePlan: true,
        reviewPlan: true,
        executeDevelopment: true,
        reviewCode: true
      },
      sandbox: {
        readOnly: true,
        workspaceWrite: true
      },
      evidence: {
        resultTransport: input.resultTransport,
        exactTokenUsage: true,
        structuredErrors: true
      },
      lifecycle: {
        taskScopedCancellation: true,
        disposableProcess: true
      },
      configuration: {
        model: true,
        reasoningEffort: input.reasoningEffort,
        serviceTier: input.serviceTier
      },
      probes: {
        executableVersion: true,
        inference: true
      }
    }
  }
}

export const BUILTIN_PROVIDER_MANIFESTS: ProviderCapabilityManifest[] = [
  builtinManifest({
    providerId: 'claude-code',
    displayName: 'Claude Code',
    defaultExecutable: 'claude',
    resultTransport: 'json',
    reasoningEffort: false,
    serviceTier: false
  }),
  builtinManifest({
    providerId: 'codex',
    displayName: 'Codex',
    defaultExecutable: 'codex',
    resultTransport: 'jsonl',
    reasoningEffort: true,
    serviceTier: true
  }),
  builtinManifest({
    providerId: 'codewhale',
    displayName: 'CodeWhale',
    defaultExecutable: 'codewhale',
    resultTransport: 'jsonl',
    reasoningEffort: false,
    serviceTier: false
  })
]

export interface ProviderCandidateAssessment {
  schemaVersion: 1
  providerId: string
  displayName: string
  upstreamVersion: string
  assessedAt: string
  status: 'contract-incomplete-preview'
  registered: false
  selectable: false
  source: string
  contractGaps: string[]
}

/**
 * Research snapshots are deliberately separate from registrations. In particular, this record
 * cannot supply a factory and is never considered by createAdapter or configuration validation.
 */
export const PROVIDER_CANDIDATE_ASSESSMENTS: ProviderCandidateAssessment[] = [
  {
    schemaVersion: 1,
    providerId: 'deepseek-harness',
    displayName: 'DeepSeek Harness',
    upstreamVersion: '0.1.1-rc.2',
    assessedAt: '2026-08-24',
    status: 'contract-incomplete-preview',
    registered: false,
    selectable: false,
    source: 'https://github.com/deepseek-ai/deepseek-harness',
    contractGaps: [
      'SDK protocol has no negotiated protocol version',
      'SDK protocol has no task-scoped cancellation or session-close contract',
      'ACP integration supports only fresh sessions and committed answers',
      'No verified workspace-write and reviewer evidence contract for this control plane'
    ]
  }
]

export class ProviderRegistry {
  private readonly registrations = new Map<string, ProviderRegistration>()

  register(manifest: ProviderCapabilityManifest, factory: ProviderFactory): void {
    const validationError = getManifestValidationError(manifest)
    if (validationError) throw new ProviderContractError(validationError)
    if (typeof factory !== 'function') throw new ProviderContractError('Provider factory is required')
    if (this.registrations.has(manifest.providerId)) {
      throw new ProviderContractError(`Provider is already registered: ${manifest.providerId}`)
    }
    this.registrations.set(manifest.providerId, {
      manifest: cloneProviderManifest(manifest),
      factory
    })
  }

  has(providerId: string): boolean {
    return this.registrations.has(providerId)
  }

  getManifest(providerId: string): ProviderCapabilityManifest | undefined {
    const manifest = this.registrations.get(providerId)?.manifest
    return manifest ? cloneProviderManifest(manifest) : undefined
  }

  listManifests(): ProviderCapabilityManifest[] {
    return [...this.registrations.values()]
      .map(registration => cloneProviderManifest(registration.manifest))
      .sort((left, right) =>
        left.providerId < right.providerId ? -1 : left.providerId > right.providerId ? 1 : 0
      )
  }

  getRoleContractError(providerId: string, role: HarnessRole): string | null {
    const manifest = this.registrations.get(providerId)?.manifest
    if (!manifest) return `Provider is not registered: ${providerId}`
    return getRoleContractError(manifest, role)
  }

  createAdapter(
    providerId: string,
    role: HarnessRole,
    cliPath: string,
    model?: string,
    runtimeConfig?: AgentRuntimeConfig
  ): AgentAdapter | undefined {
    const registration = this.registrations.get(providerId)
    if (!registration) return undefined
    if (getRoleContractError(registration.manifest, role)) return undefined

    const adapter = registration.factory(role, cliPath, model, runtimeConfig)
    if (getAdapterContractError(adapter, registration.manifest, role)) return undefined
    return adapter
  }
}

const registry = new ProviderRegistry()

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

/** Register a factory that was compiled into the trusted manager process. */
export function registerProvider(
  manifest: ProviderCapabilityManifest,
  factory: ProviderFactory
): void {
  registry.register(manifest, factory)
  writeStructuredLog({
    eventType: 'agent.provider_registered',
    provider: manifest.providerId,
    attributes: {
      manifestSchemaVersion: manifest.schemaVersion,
      adapterVersion: manifest.adapterVersion,
      origin: manifest.origin
    }
  })
}

/**
 * Known built-ins are available to pure validation before application startup. Custom providers
 * are known only after an explicit compiled registration.
 */
export function getKnownProviderManifest(
  providerId: string
): ProviderCapabilityManifest | undefined {
  const manifest =
    registry.getManifest(providerId) ??
    BUILTIN_PROVIDER_MANIFESTS.find(manifest => manifest.providerId === providerId)
  return manifest ? cloneProviderManifest(manifest) : undefined
}

export function getProviderRoleContractError(
  providerId: string,
  role: HarnessRole
): string | null {
  const manifest = getKnownProviderManifest(providerId)
  if (!manifest) return `Provider is not registered: ${providerId}`
  return getRoleContractError(manifest, role)
}

export function getProviderSelectionContractError(input: {
  providerId: string
  role: HarnessRole
  model?: string
  reasoningEffort?: string
  serviceTier?: string
}): string | null {
  const roleError = getProviderRoleContractError(input.providerId, input.role)
  if (roleError) return roleError
  const manifest = getKnownProviderManifest(input.providerId)
  if (!manifest) return `Provider is not registered: ${input.providerId}`
  if (input.model !== undefined && !manifest.capabilities.configuration.model) {
    return `Provider ${input.providerId} does not support model selection`
  }
  if (
    input.reasoningEffort !== undefined &&
    !manifest.capabilities.configuration.reasoningEffort
  ) {
    return `Provider ${input.providerId} does not support reasoningEffort`
  }
  if (input.serviceTier !== undefined && !manifest.capabilities.configuration.serviceTier) {
    return `Provider ${input.providerId} does not support serviceTier`
  }
  return null
}

export function isProviderRegistered(providerId: string): boolean {
  return registry.has(providerId)
}

export function getProviderManifest(
  providerId: string
): ProviderCapabilityManifest | undefined {
  return registry.getManifest(providerId)
}

export function getProviderDefaultExecutable(providerId: string): string | undefined {
  return getKnownProviderManifest(providerId)?.defaultExecutable
}

export function getProviderContractBinding(
  providerId: string
): ProviderContractBinding | undefined {
  const manifest = getKnownProviderManifest(providerId)
  if (!manifest) return undefined
  return {
    schemaVersion: manifest.schemaVersion,
    contract: manifest.contract,
    providerId: manifest.providerId,
    adapterVersion: manifest.adapterVersion,
    manifestSha256: createHash('sha256').update(canonicalJson(manifest), 'utf8').digest('hex')
  }
}

/** Safe, serializable registry snapshot for the read-only Settings API. */
export function getRegisteredProviderManifests(): ProviderCapabilityManifest[] {
  return registry.listManifests()
}

export function getProviderCandidateAssessments(): ProviderCandidateAssessment[] {
  return structuredClone(PROVIDER_CANDIDATE_ASSESSMENTS)
}

export function createAdapter(
  provider: string,
  role: HarnessRole,
  cliPath: string,
  model?: string,
  runtimeConfig?: AgentRuntimeConfig
): AgentAdapter | undefined {
  const contractError = registry.getRoleContractError(provider, role)
  if (contractError) {
    logRuntimeWarning({
      eventType: 'agent.provider_contract_rejected',
      attributes: { role }
    })
    return undefined
  }

  const adapter = registry.createAdapter(provider, role, cliPath, model, runtimeConfig)
  if (!adapter) {
    logRuntimeWarning({
      eventType: 'agent.provider_adapter_rejected',
      attributes: { role }
    })
  }
  return adapter
}

/** Built-ins are idempotently installed; registration does not select or enable any role. */
export function registerBuiltinProviders(): void {
  const factories: Record<string, ProviderFactory> = {
    'claude-code': (role, cliPath, model) => new ClaudeCodeAdapter(role, cliPath, model),
    codex: (role, cliPath, model, runtimeConfig) =>
      new CodexAdapter(role, cliPath, model, runtimeConfig),
    codewhale: (role, cliPath, model) => new CodeWhaleAdapter(role, cliPath, model)
  }

  for (const manifest of BUILTIN_PROVIDER_MANIFESTS) {
    if (!registry.has(manifest.providerId)) {
      registerProvider(manifest, factories[manifest.providerId])
    }
  }
}

/** Backward-compatible name list; prefer capability manifests for new callers. */
export function getRegisteredProviders(): string[] {
  return getRegisteredProviderManifests().map(manifest => manifest.providerId)
}

export type {
  HarnessRole,
  ProviderCapabilityManifest,
  ProviderContractBinding,
  ProviderFactory
} from './provider-contract.js'
