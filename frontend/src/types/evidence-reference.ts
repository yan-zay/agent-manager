export interface EvidenceReferenceCapabilities {
  policyVersion: 'local-accepted-evidence-v1'
  trustSources: ['local_control']
  acceptedAttestations: ['unsigned_internal']
  usageScope: 'context_only'
  maxReferencesPerTask: number
  requirements: {
    declaredTaskDependency: true
    upstreamCompleted: true
    localHumanAcceptanceAudit: true
    completedExecuteRun: true
    localNormalizedExecutionHistory: true
    verifiedWorkspaceManifestAndCas: true
  }
  inheritedAuthorities: EvidenceReferenceInheritedAuthorities
  importedUntrustedAccepted: false
  externalUnsignedAccepted: false
}
export interface EvidenceReferenceInheritedAuthorities {
  executionAuthorization: false
  verificationWaiver: false
  reviewerApproval: false
  humanAcceptance: false
}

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
  trustSource: 'local_control'
  attestation: 'unsigned_internal'
  usageScope: 'context_only'
  createdBy: string
  requestId: string
  createdAt: string
}

export interface TaskEvidenceReferenceState {
  taskId: string
  references: TaskEvidenceReference[]
  referenceCount: number
  validated: true
  validationPolicy: 'local-accepted-evidence-v1'
  usageScope: 'context_only'
  inheritedAuthorities: EvidenceReferenceInheritedAuthorities
}
