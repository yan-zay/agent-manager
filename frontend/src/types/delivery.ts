export type DeliveryProvider = 'github' | 'gitlab'
export type DeliveryRequestState = 'prepared' | 'authorized' | 'cancelled'

export interface DeliveryTarget {
  provider: DeliveryProvider
  repository: string
  baseBranch: string
}

export interface DeliveryPublishability {
  ready: boolean
  blockers: string[]
}

export interface DeliveryCapabilities {
  policyVersion: string
  providers: DeliveryProvider[]
  operations: {
    preview: boolean
    prepare: boolean
    authorize: boolean
    publish: false
    merge: false
    commit: false
    forcePush: false
    deleteBranch: false
  }
  registeredExternalAdapters: string[]
  stages: Array<'preview' | 'prepared' | 'authorized'>
  note: string
}

export interface DeliveryEvidenceSummary {
  binding: {
    task: { id: string; status: string; updatedAt: string }
    source: {
      branch: string
      headCommit: string
      snapshotId: string
      executionVersion: number
    }
    verification: { profileSha256: string; profileVersion: string }
    publishability: DeliveryPublishability
  }
  integrity: { algorithm: 'sha256'; evidenceSha256: string }
  attestation: {
    status: 'unsigned'
    authenticity: 'not_authenticated'
    warning: string
  }
}

export interface DraftDeliveryInput extends DeliveryTarget {
  title?: string
  body?: string
}

export interface DraftDeliveryPreview {
  state: 'preview'
  externalWritePerformed: false
  target: DeliveryTarget
  title: string
  body: string
  evidence: DeliveryEvidenceSummary
  evidenceSha256: string
  publishability: DeliveryPublishability
}

export interface DeliveryRequestRecord {
  id: string
  taskId: string
  runId: string
  target: DeliveryTarget
  mode: 'draft'
  sourceBranch: string
  sourceHeadCommit: string
  sourceSnapshotId: string
  executionVersion: number
  title: string
  body: string
  evidence: DeliveryEvidenceSummary
  evidenceSha256: string
  state: DeliveryRequestState
  createdAt: string
  updatedAt: string
}

export interface DeliveryAuthorizationRecord {
  id: string
  deliveryRequestId: string
  taskId: string
  actorLabel: string
  reason: string
  riskAcknowledged: true
  evidenceSha256: string
  sourceSnapshotId: string
  sourceHeadCommit: string
  sourceBranch: string
  expiresAt: string
  consumedAt?: string
  revokedAt?: string
  createdAt: string
}
