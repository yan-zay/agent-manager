export type HarnessRole = 'A' | 'B' | 'C'

export interface ProviderCapabilityManifest {
  schemaVersion: 1
  contract: 'ai-factory.agent-harness/v1'
  providerId: string
  displayName: string
  adapterVersion: string
  origin: 'builtin' | 'compiled'
  defaultExecutable: string
  supportedRoles: HarnessRole[]
  activation: {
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
      resultTransport: 'json' | 'jsonl'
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

export interface ProviderInventory {
  schemaVersion: 1
  providers: ProviderCapabilityManifest[]
  candidates: ProviderCandidateAssessment[]
}

/**
 * Mirror the public role contract for immediate UI feedback. The backend repeats this validation
 * for every configuration write and remains authoritative.
 */
export function getProviderRoleContractError(
  manifest: ProviderCapabilityManifest,
  role: HarnessRole
): string | null {
  if (!manifest.supportedRoles.includes(role)) return `未声明支持角色 ${role}`

  const missing: string[] = []
  const { operations, sandbox, evidence, lifecycle } = manifest.capabilities
  if (!sandbox.readOnly) missing.push('只读沙箱')
  if (!evidence.exactTokenUsage) missing.push('精确 Token 证据')
  if (!evidence.structuredErrors) missing.push('结构化错误')
  if (!lifecycle.taskScopedCancellation) missing.push('任务级取消')
  if (!lifecycle.disposableProcess) missing.push('一次性进程')

  if (role === 'A') {
    if (!operations.generatePlan) missing.push('方案生成')
    if (!operations.executeDevelopment) missing.push('开发执行')
    if (!sandbox.workspaceWrite) missing.push('受控工作区写入')
  } else {
    if (!operations.reviewPlan) missing.push('方案审查')
    if (!operations.reviewCode) missing.push('代码审查')
  }

  return missing.length > 0 ? `缺少：${missing.join('、')}` : null
}

export function findProviderManifest(
  inventory: ProviderInventory | null | undefined,
  providerId: string
): ProviderCapabilityManifest | undefined {
  return inventory?.providers.find(
    (provider) => provider.providerId === providerId
  )
}

export interface ProviderSelectOption {
  providerId: string
  label: string
  disabled: boolean
  configuredUnavailable: boolean
  issue: string | null
}

/**
 * Build a role-scoped select list without ever dropping the configured value. A missing or
 * contract-incompatible provider is retained as a disabled red-state option so merely opening
 * the editor cannot silently migrate the role to another harness.
 */
export function getProviderSelectOptions(
  inventory: ProviderInventory | null | undefined,
  role: HarnessRole,
  configuredProviderId: string
): ProviderSelectOption[] {
  if (!inventory) {
    return configuredProviderId
      ? [
          {
            providerId: configuredProviderId,
            label: configuredProviderId,
            disabled: false,
            configuredUnavailable: false,
            issue: null
          }
        ]
      : []
  }

  const options = inventory.providers
    .map((provider) => {
      const issue = getProviderRoleContractError(provider, role)
      return {
        providerId: provider.providerId,
        label: provider.displayName,
        disabled: issue !== null,
        configuredUnavailable: false,
        issue
      }
    })
    .filter((option) => !option.disabled)

  const configuredManifest = findProviderManifest(
    inventory,
    configuredProviderId
  )
  const configuredIssue = configuredManifest
    ? getProviderRoleContractError(configuredManifest, role)
    : `Provider ${configuredProviderId} 当前未注册`

  if (configuredProviderId && configuredIssue) {
    options.unshift({
      providerId: configuredProviderId,
      label: `${configuredProviderId}（已配置但不可用）`,
      disabled: true,
      configuredUnavailable: true,
      issue: configuredIssue
    })
  }

  return options
}

export function getConfiguredProviderIssue(
  inventory: ProviderInventory | null | undefined,
  role: HarnessRole,
  configuredProviderId: string
): string | null {
  if (!inventory) return null
  const manifest = findProviderManifest(inventory, configuredProviderId)
  if (!manifest)
    return `Provider ${configuredProviderId} 当前未注册；已保留原值，不能保存或执行。`
  const roleError = getProviderRoleContractError(manifest, role)
  return roleError
    ? `Provider ${configuredProviderId} 不满足角色 ${role} 契约：${roleError}；已保留原值，不能保存或执行。`
    : null
}
