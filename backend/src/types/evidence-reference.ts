export type EvidenceReferenceTrustSource = 'local_control'
export type EvidenceReferenceAttestation = 'unsigned_internal'
export type EvidenceReferenceUsageScope = 'context_only'

/**
 * An immutable pointer to evidence produced and accepted by this control plane. The pointer is
 * contextual input only: every downstream task still needs its own plan authorization, required
 * verification, independent reviewers and human acceptance.
 */
export interface TaskEvidenceReference {
  id: string
  taskId: string
  upstreamTaskId: string
  upstreamRunId: string
  upstreamExecutionVersion: number
  executionHistoryRecordId: string
  executionArtifactSha256?: string
  workspaceSnapshotId: string
  evidenceRootSha256: string
  acceptanceAuditEventId: string
  acceptanceEventSha256: string
  executionPayloadSha256: string
  workspaceManifestSha256: string
  workspaceArtifactCount: number
  bindingSha256: string
  trustSource: EvidenceReferenceTrustSource
  attestation: EvidenceReferenceAttestation
  usageScope: EvidenceReferenceUsageScope
  createdBy: string
  requestId: string
  createdAt: Date
}
export interface TaskEvidenceReferenceState {
  taskId: string
  references: TaskEvidenceReference[]
  referenceCount: number
  validated: true
  validationPolicy: 'local-accepted-evidence-v1'
  usageScope: EvidenceReferenceUsageScope
  inheritedAuthorities: {
    executionAuthorization: false
    verificationWaiver: false
    reviewerApproval: false
    humanAcceptance: false
  }
}
