export type RecommendationConfidenceLevel = 'low' | 'medium' | 'high'

export interface RecommendationConfidence {
  level: RecommendationConfidenceLevel
  score: number
  basis: 'eligible_local_sample_count'
}

export interface UnavailableRecommendation {
  status: 'unavailable'
  sampleSize: number
  minimumRequired: number
  reasonCode: string
  reason: string
}

export interface AvailableRecommendation<T> {
  status: 'available'
  sampleSize: number
  minimumRequired: number
  confidence: RecommendationConfidence
  recommendation: T
  reasons: Array<{ code: string; message: string }>
}

export type HistoricalRecommendation<T> =
  UnavailableRecommendation | AvailableRecommendation<T>

export interface HistoricalRiskRecommendation {
  level: 'low' | 'medium' | 'high'
  policyOverride: false
  directExecutionEligible: null
  features: {
    adverseOutcomes: number
    adverseRate: number
    historicalRiskDistribution: Record<'low' | 'medium' | 'high', number>
    expectedChangedFilesP50: number
    expectedChangedFilesP90: number
    expectedChangedBytesP50: number
    expectedChangedBytesP90: number
    targetExpectedChangedFiles: number | null
    targetExpectedChangedBytes: number | null
  }
}

export type HistoricalBudgetDimension =
  | 'tokens'
  | 'estimatedCostUsd'
  | 'wallClockMs'
  | 'artifactBytes'
  | 'outputBytes'
  | 'processRssBytes'

export interface HistoricalBudgetDimensionRecommendation {
  status: 'available' | 'unavailable'
  observations: number
  quantile: 'p90'
  observedP90: number
  safetyFactor: 1.25
  recommendedLimit: number | null
  hardLimit: number
  cappedByHardLimit: boolean
  reasonCode?: 'NO_POSITIVE_OBSERVATIONS'
}

export interface HistoricalBudgetRecommendation {
  successfulSamples: number
  dimensions: Record<
    HistoricalBudgetDimension,
    HistoricalBudgetDimensionRecommendation
  >
}

export interface HistoricalVerificationRecommendation {
  action:
    'retain_current' | 'strengthen_or_diagnose' | 'define_required_profile'
  currentProfile: {
    source: 'stored' | 'auto-detected'
    profileSha256: string
    version: string
    totalCommandCount: number
    requiredCommandCount: number
    commandFingerprints: string[]
  }
  matchingProfileSamples: number
  matchingProfileAdverseRate: number
}

export interface HistoricalRecommendationReport {
  schemaVersion: 1
  algorithmVersion: 'historical-advisory-v1'
  generatedAt: string
  mode: 'advisory_only'
  applied: false
  projectKeySha256: string
  inputSha256: string
  evidence: {
    source: 'local_control_plane'
    windowDays: number
    from: string
    to: string
    candidateSamples: number
    trustedSamples: number
    excludedSamples: number
    minimumRequired: number
    maximumSamples: number
  }
  risk: HistoricalRecommendation<HistoricalRiskRecommendation>
  budget: HistoricalRecommendation<HistoricalBudgetRecommendation>
  verification: HistoricalRecommendation<HistoricalVerificationRecommendation>
  guardrails: {
    mutatesPolicy: false
    mutatesBudget: false
    mutatesVerificationProfile: false
    mayRemoveRequiredVerification: false
    enablesDirectExecution: false
    leavesLocalMachine: false
  }
  limitations: string[]
}
