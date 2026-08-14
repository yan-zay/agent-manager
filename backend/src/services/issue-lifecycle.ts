import { createHash, randomUUID } from 'crypto'
import type {
  AgentRole,
  CodeIssue,
  CodeReview,
  IssueLifecycleStatus,
  IssueSourceEvidence,
  VerificationResult
} from '../types/session.js'

type ReviewerRole = 'B' | 'C'

export interface IssueLifecycleContext {
  runId: string
  snapshotId?: string
  executionVersion: number
  now?: Date
  idFactory?: () => string
}

export interface ReviewerReviewDraft {
  role: ReviewerRole
  issues: CodeIssue[]
  suggestions: string[]
  overallAssessment: string
}

export interface LifecycleReconciliation {
  reviews: CodeReview[]
  addedReviews: CodeReview[]
  blockingIssues: CodeIssue[]
  resolvedFingerprints: string[]
}

const SEVERITY_RANK: Record<CodeIssue['severity'], number> = {
  critical: 4,
  major: 3,
  minor: 2,
  info: 1
}

function normalizeText(value?: string): string {
  return (value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\\/g, '/')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

function normalizeFile(value?: string): string {
  return (value || '')
    .normalize('NFKC')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .toLowerCase()
}

/**
 * Stable root-cause fingerprint. New reviewer prompts provide rootCause. Legacy findings fall
 * back to file + line (which still merges B/C wording differences on the same location), then
 * normalized description when no location is available.
 */
export function createIssueFingerprint(issue: Pick<CodeIssue, 'source' | 'rootCause' | 'file' | 'line' | 'description'>): string {
  const source = issue.source || 'review'
  const file = normalizeFile(issue.file)
  const rootCause = normalizeText(issue.rootCause)
  const fallback = file && issue.line ? `location:${issue.line}` : normalizeText(issue.description)
  const key = [source, file, rootCause || fallback].join('|')
  return `issue:sha256:${createHash('sha256').update(key).digest('hex')}`
}

function issueStatus(issue: CodeIssue): IssueLifecycleStatus {
  if (issue.status) return issue.status
  return issue.decision === 'rejected' ? 'waived' : 'open'
}

function sourceKey(source: IssueSourceEvidence): string {
  return [
    source.source,
    source.agent,
    source.runId || '',
    source.snapshotId || '',
    String(source.executionVersion || ''),
    source.verificationName || ''
  ].join('|')
}

function mergeSources(...sourceLists: Array<IssueSourceEvidence[] | undefined>): IssueSourceEvidence[] {
  const merged = new Map<string, IssueSourceEvidence>()
  for (const source of sourceLists.flatMap(list => list || [])) {
    merged.set(sourceKey(source), { ...source })
  }
  return [...merged.values()]
}

function latestIssues(reviews: CodeReview[]): Map<string, CodeIssue> {
  const latest = new Map<string, CodeIssue>()
  for (const review of reviews) {
    if (review.invalidatedAt) continue
    for (const issue of review.issues) {
      if (issue.fingerprint) latest.set(issue.fingerprint, issue)
    }
  }
  return latest
}

function normalizeExistingReviews(reviews: CodeReview[]): CodeReview[] {
  return reviews.map(review => ({
    ...review,
    issues: review.issues.map(issue => {
      const fingerprint = issue.fingerprint || createIssueFingerprint(issue)
      const source: IssueSourceEvidence = {
        source: issue.source || 'review',
        agent: review.agent,
        runId: review.runId,
        snapshotId: review.workspaceSnapshotId,
        executionVersion: review.version,
        observedAt: review.timestamp
      }
      return {
        ...issue,
        fingerprint,
        status: issueStatus(issue),
        sources: mergeSources(issue.sources, [source])
      }
    })
  }))
}

function chooseCanonicalIssue(issues: CodeIssue[]): CodeIssue {
  const sorted = [...issues].sort((left, right) => {
    const severity = SEVERITY_RANK[right.severity] - SEVERITY_RANK[left.severity]
    if (severity !== 0) return severity
    const detail = right.description.length - left.description.length
    if (detail !== 0) return detail
    return left.description.localeCompare(right.description)
  })
  const canonical = { ...sorted[0] }
  const suggestions = [...new Set(issues.map(issue => issue.suggestion?.trim()).filter(Boolean))]
  if (suggestions.length > 0) canonical.suggestion = suggestions.join('\n')
  return canonical
}

function currentIssue(
  canonical: CodeIssue,
  observations: IssueSourceEvidence[],
  previous: CodeIssue | undefined,
  context: IssueLifecycleContext
): CodeIssue {
  const previousStatus = previous ? issueStatus(previous) : undefined
  const status: IssueLifecycleStatus =
    previousStatus === 'resolved'
      ? 'reopened'
      : previousStatus === 'waived'
        ? 'waived'
        : previousStatus === 'reopened'
          ? 'reopened'
          : 'open'

  return {
    ...canonical,
    id: previous?.id || context.idFactory?.() || randomUUID(),
    source: canonical.source || 'review',
    fingerprint: canonical.fingerprint || createIssueFingerprint(canonical),
    status,
    sources: mergeSources(previous?.sources, canonical.sources, observations),
    decision: previous?.decision,
    comment: previous?.comment,
    decidedAt: previous?.decidedAt,
    decisionEvidence: previous?.decisionEvidence,
    resolutionEvidence: status === 'waived' ? previous?.resolutionEvidence : undefined
  }
}

function resolveIssue(
  issue: CodeIssue,
  context: IssueLifecycleContext,
  evidence: { reviewerRoles?: AgentRole[]; verificationNames?: string[] }
): boolean {
  const status = issueStatus(issue)
  if (status !== 'open' && status !== 'reopened') return false
  issue.status = 'resolved'
  issue.resolutionEvidence = {
    runId: context.runId,
    snapshotId: context.snapshotId,
    executionVersion: context.executionVersion,
    reviewerRoles: evidence.reviewerRoles,
    verificationNames: evidence.verificationNames,
    resolvedAt: context.now || new Date()
  }
  return true
}

/** Merge B/C root causes for one immutable snapshot and reconcile prior issue state. */
export function reconcileReviewerIssues(
  existingReviews: CodeReview[],
  drafts: ReviewerReviewDraft[],
  context: IssueLifecycleContext
): LifecycleReconciliation {
  const reviews = normalizeExistingReviews(existingReviews)
  const previous = latestIssues(reviews)
  const groups = new Map<
    string,
    { owner: ReviewerRole; issues: CodeIssue[]; observations: IssueSourceEvidence[] }
  >()
  const observedAt = context.now || new Date()

  for (const draft of drafts) {
    for (const rawIssue of draft.issues) {
      const issue = { ...rawIssue, source: 'review' as const }
      const fingerprint = createIssueFingerprint(issue)
      issue.fingerprint = fingerprint
      const observation: IssueSourceEvidence = {
        source: 'review',
        agent: draft.role,
        runId: context.runId,
        snapshotId: context.snapshotId,
        executionVersion: context.executionVersion,
        observedAt
      }
      const group = groups.get(fingerprint)
      if (group) {
        group.issues.push(issue)
        group.observations.push(observation)
        if (draft.role < group.owner) group.owner = draft.role
      } else {
        groups.set(fingerprint, {
          owner: draft.role,
          issues: [issue],
          observations: [observation]
        })
      }
    }
  }

  const currentFingerprints = new Set(groups.keys())
  const resolvedFingerprints: string[] = []
  for (const [fingerprint, prior] of previous) {
    if (prior.source === 'verification' || currentFingerprints.has(fingerprint)) continue
    if (
      resolveIssue(prior, context, {
        reviewerRoles: drafts.map(draft => draft.role)
      })
    ) {
      resolvedFingerprints.push(fingerprint)
    }
  }

  const issuesByOwner = new Map<ReviewerRole, CodeIssue[]>([
    ['B', []],
    ['C', []]
  ])
  for (const [fingerprint, group] of groups) {
    const canonical = chooseCanonicalIssue(group.issues)
    canonical.fingerprint = fingerprint
    const issue = currentIssue(canonical, group.observations, previous.get(fingerprint), context)
    const ownedIssues = issuesByOwner.get(group.owner)
    if (ownedIssues) ownedIssues.push(issue)
  }

  const addedReviews: CodeReview[] = drafts.map(draft => ({
    id: context.idFactory?.() || randomUUID(),
    runId: context.runId,
    workspaceSnapshotId: context.snapshotId,
    agent: draft.role,
    version: context.executionVersion,
    issues: issuesByOwner.get(draft.role) || [],
    suggestions: [...draft.suggestions],
    overallAssessment: draft.overallAssessment,
    timestamp: observedAt
  }))
  const blockingIssues = addedReviews
    .flatMap(review => review.issues)
    .filter(issue => issue.status === 'open' || issue.status === 'reopened')

  return {
    reviews: [...reviews, ...addedReviews],
    addedReviews,
    blockingIssues,
    resolvedFingerprints
  }
}

function issueForVerification(
  result: VerificationResult,
  previous: CodeIssue | undefined,
  context: IssueLifecycleContext
): CodeIssue {
  const rootCause = `verification:${result.name}`
  const base: CodeIssue = {
    source: 'verification',
    rootCause,
    severity: 'critical',
    description: `验证失败: ${result.name}`,
    suggestion: `请修复后重新运行验证。完整输出：\n\`\`\`\n${result.output}\n\`\`\``,
    decision: 'adopted',
    comment: '必选验证门禁自动采纳',
    decidedAt: context.now || new Date()
  }
  base.fingerprint = createIssueFingerprint(base)
  const observation: IssueSourceEvidence = {
    source: 'verification',
    agent: 'A',
    runId: context.runId,
    snapshotId: context.snapshotId,
    executionVersion: context.executionVersion,
    verificationName: result.name,
    observedAt: context.now || new Date()
  }
  const issue = currentIssue(base, [observation], previous, context)
  issue.decision = 'adopted'
  issue.comment = '必选验证门禁自动采纳'
  issue.decidedAt = context.now || new Date()
  issue.decisionEvidence = {
    decision: 'adopted',
    actor: 'control-plane',
    runId: context.runId,
    snapshotId: context.snapshotId,
    executionVersion: context.executionVersion,
    comment: issue.comment,
    decidedAt: issue.decidedAt
  }
  return issue
}

/** Reconcile required Verification Profile failures against the current immutable snapshot. */
export function reconcileVerificationIssues(
  existingReviews: CodeReview[],
  verificationResults: VerificationResult[],
  context: IssueLifecycleContext
): LifecycleReconciliation {
  const reviews = normalizeExistingReviews(existingReviews)
  const previous = latestIssues(reviews)
  const requiredFailures = verificationResults.filter(
    result => result.required && !result.passed && result.classification !== 'historical_failure'
  )
  const failureIssues = requiredFailures.map(result => {
    const probe: CodeIssue = {
      source: 'verification',
      rootCause: `verification:${result.name}`,
      severity: 'critical',
      description: `验证失败: ${result.name}`
    }
    const fingerprint = createIssueFingerprint(probe)
    return issueForVerification(result, previous.get(fingerprint), context)
  })
  const failureFingerprints = new Set(
    failureIssues
      .map(issue => issue.fingerprint)
      .filter((fingerprint): fingerprint is string => Boolean(fingerprint))
  )
  const passedFingerprints = new Map<string, string>()
  for (const result of verificationResults.filter(
    result => result.passed || result.classification === 'historical_failure'
  )) {
    const probe: CodeIssue = {
      source: 'verification',
      rootCause: `verification:${result.name}`,
      severity: 'info',
      description: result.name
    }
    passedFingerprints.set(createIssueFingerprint(probe), result.name)
  }

  const resolvedFingerprints: string[] = []
  for (const [fingerprint, prior] of previous) {
    if (prior.source !== 'verification' || failureFingerprints.has(fingerprint)) continue
    const verificationName = passedFingerprints.get(fingerprint)
    if (!verificationName) continue
    if (resolveIssue(prior, context, { verificationNames: [verificationName] })) {
      resolvedFingerprints.push(fingerprint)
    }
  }

  const addedReviews: CodeReview[] = []
  if (failureIssues.length > 0) {
    addedReviews.push({
      id: context.idFactory?.() || randomUUID(),
      runId: context.runId,
      workspaceSnapshotId: context.snapshotId,
      agent: 'A',
      version: context.executionVersion,
      issues: failureIssues,
      suggestions: [
        `以下验证命令失败，必须修复：${requiredFailures.map(result => result.name).join(', ')}`
      ],
      overallAssessment: `${requiredFailures.length} 个必选验证失败，任务无法收敛`,
      timestamp: context.now || new Date()
    })
  }

  return {
    reviews: [...reviews, ...addedReviews],
    addedReviews,
    blockingIssues: failureIssues,
    resolvedFingerprints
  }
}

export function applyIssueDecision(
  issue: CodeIssue,
  review: Pick<CodeReview, 'runId' | 'workspaceSnapshotId' | 'version'>,
  decision: 'adopted' | 'rejected' | 'deferred',
  comment?: string,
  now: Date = new Date()
): void {
  issue.fingerprint ||= createIssueFingerprint(issue)
  issue.decision = decision
  issue.comment = comment
  issue.decidedAt = now
  issue.status =
    decision === 'rejected'
      ? 'waived'
      : issue.status === 'waived'
        ? issue.resolutionEvidence
          ? 'reopened'
          : 'open'
        : issueStatus(issue)
  issue.decisionEvidence = {
    decision,
    actor: 'human',
    runId: review.runId,
    snapshotId: review.workspaceSnapshotId,
    executionVersion: review.version,
    comment,
    decidedAt: now
  }
}

/** Latest lifecycle record for every fingerprint, used by the awaiting-acceptance gate. */
export function getUnresolvedAdoptedIssues(reviews: CodeReview[]): CodeIssue[] {
  const latest = latestIssues(normalizeExistingReviews(reviews))
  return [...latest.values()].filter(issue => {
    if (issue.decision !== 'adopted') return false
    const resolution = issue.resolutionEvidence
    if (issue.status !== 'resolved' || !resolution?.snapshotId) return true

    const decisionVersion = issue.decisionEvidence?.executionVersion
    if (decisionVersion !== undefined) {
      return (
        resolution.executionVersion === undefined || resolution.executionVersion <= decisionVersion
      )
    }

    // Legacy decisions do not have an execution version. At minimum, require evidence from a
    // different immutable snapshot so an earlier/same-snapshot observation cannot self-resolve.
    const decisionSnapshot = issue.decisionEvidence?.snapshotId
    return Boolean(decisionSnapshot && resolution.snapshotId === decisionSnapshot)
  })
}
