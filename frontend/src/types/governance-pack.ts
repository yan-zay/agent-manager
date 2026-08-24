export type GovernancePackKind = 'risk_policy' | 'verification_profile'
export type GovernancePackSource = 'builtin' | 'imported_untrusted'

export const GOVERNANCE_PACK_ACTIVATION_CONFIRMATION =
  'ACTIVATE_LOCAL_GOVERNANCE_PACK'
export const GOVERNANCE_PACK_RELAXATION_CONFIRMATION =
  'ALLOW_LOCAL_GOVERNANCE_RELAXATION'
export const GOVERNANCE_PACK_EXPORT_SCHEMA =
  'ai-factory/governance-pack-export/v1'

export interface GovernancePackManifest {
  schemaVersion: string
  packKey: string
  kind: GovernancePackKind
  version: string
  name: string
  description: string
  explanations: string[]
  compatibility: {
    minimumDatabaseSchema: number
    maximumDatabaseSchema?: number
  }
  payload:
    | { policy: Record<string, unknown> }
    | {
        profileName: string
        commands: Array<{
          name: string
          command: string
          required: true
          timeout: number
        }>
      }
}

export interface GovernancePackRecord {
  id: string
  packKey: string
  kind: GovernancePackKind
  version: string
  schemaVersion: string
  manifest: GovernancePackManifest
  manifestSha256: string
  source: GovernancePackSource
  createdBy: string
  createdAt: string
}

export interface GovernancePackExport {
  schemaVersion: typeof GOVERNANCE_PACK_EXPORT_SCHEMA
  manifestSha256: string
  manifest: GovernancePackManifest
}

export interface GovernancePackPreview {
  manifest: GovernancePackManifest
  manifestSha256: string
  targetKind: 'global' | 'repository'
  requiresProjectPath: boolean
  importedDisposition: 'candidate_only'
  inheritedAuthorities: {
    directExecution: false
    verificationWaiver: false
    taskAuthorization: false
  }
  effects: string[]
  relaxations: string[]
  requiresRelaxationConfirmation: boolean
  activationReady: boolean
  targetKeySha256?: string
  currentGateSha256?: string
  impactSha256?: string
}

export interface GovernancePackActivationRequest {
  confirmation: string
  expectedManifestSha256: string
  expectedImpactSha256: string
  reason: string
  projectPath?: string
  relaxationConfirmation?: string
}
