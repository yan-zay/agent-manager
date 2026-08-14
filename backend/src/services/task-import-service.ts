import { randomUUID } from 'node:crypto'
import { withTransaction } from '../db.js'
import type {
  ChatMessage,
  FinalPlan,
  TaskPathPolicy
} from '../types/session.js'
import {
  EVIDENCE_SECTION_NAMES,
  type EvidenceManifest,
  verifyEvidenceManifest
} from './evidence-bundle-service.js'
import { appendTaskAuditEventWithClient, canonicalJson, sha256 } from './task-audit-service.js'
import {
  appendTaskHistoryRecordWithClient,
  preserveImportedEvidenceWithClient,
  TASK_HISTORY_STORAGE_VERSION
} from './task-history-store.js'

export class ImportPackageIntegrityError extends Error {
  readonly statusCode = 400

  constructor(message: string) {
    super(message)
    this.name = 'ImportPackageIntegrityError'
  }
}

export interface StrictTaskImportInput {
  task: {
    name: string
    requirement: string
    description?: string
    ultracode?: boolean
    workflow?: boolean
    projectName?: string
    projectPath?: string
    branch?: string
    pathPolicy: TaskPathPolicy
  }
  messages: Array<{
    role: string
    type: string
    content: string
    metadata?: Record<string, unknown>
    timestamp?: string | Date
  }>
  planVersions: Array<{
    content: string
    timestamp?: string | Date
  }>
  finalPlan?: FinalPlan
  rawPackage: Record<string, unknown>
  requestId: string
  actorLabel: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function inspectDeclaredEvidenceIntegrity(payload: Record<string, unknown>): {
  internalIntegrity: 'not_declared' | 'verified'
  claimedRootSha256?: string
} {
  if (payload.evidenceManifest === undefined) return { internalIntegrity: 'not_declared' }
  if (!isRecord(payload.evidenceManifest)) {
    throw new ImportPackageIntegrityError('evidenceManifest must be an object')
  }
  const missing = EVIDENCE_SECTION_NAMES.filter(
    section => !Object.prototype.hasOwnProperty.call(payload, section)
  )
  if (missing.length > 0) {
    throw new ImportPackageIntegrityError(
      `Declared evidence bundle is missing section(s): ${missing.join(', ')}`
    )
  }
  const manifest = payload.evidenceManifest as unknown as EvidenceManifest
  if (
    typeof manifest.rootHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(manifest.rootHash) ||
    !verifyEvidenceManifest(
      Object.fromEntries(EVIDENCE_SECTION_NAMES.map(section => [section, payload[section]])),
      manifest
    )
  ) {
    throw new ImportPackageIntegrityError('Declared evidence bundle failed hash verification')
  }
  return { internalIntegrity: 'verified', claimedRootSha256: manifest.rootHash }
}

function importedTimestamp(value: string | Date | undefined): Date {
  const parsed = value === undefined ? new Date() : new Date(value)
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed
}

/**
 * Import is intentionally one database transaction. CAS writes happen before their reference row;
 * a rollback can leave only an unreachable content-addressed file, which the grace-period GC may
 * collect, but cannot leave a visible task, authorization, audit, or trusted execution fragment.
 */
export async function importTaskAtomically(input: StrictTaskImportInput): Promise<string> {
  const integrity = inspectDeclaredEvidenceIntegrity(input.rawPackage)
  return withTransaction(async client => {
    const result = await client.execute(
      `INSERT INTO tasks
       (name, description, requirement, status, auto_execute, ultracode, workflow,
        project_name, project_path, branch, base_commit, path_policy, verification_waiver,
        messages, plan_versions, final_plan, human_approval, execution_versions, code_reviews,
        history_storage_version, message_count, plan_version_count, execution_version_count,
        code_review_count)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, ?, NULL,
               JSON_ARRAY(), JSON_ARRAY(), ?, NULL, JSON_ARRAY(), JSON_ARRAY(), ?, 0, 0, 0, 0)`,
      [
        input.task.name,
        input.task.description || null,
        input.task.requirement,
        input.finalPlan ? 'plan_ready' : 'planning',
        input.task.ultracode ? 1 : 0,
        input.task.workflow ? 1 : 0,
        input.task.projectName || null,
        input.task.projectPath || null,
        input.task.branch || 'main',
        canonicalJson(input.task.pathPolicy),
        input.finalPlan ? canonicalJson(input.finalPlan) : null,
        TASK_HISTORY_STORAGE_VERSION
      ]
    )
    const taskId = String(result.insertId)
    const createdMessage: ChatMessage = {
      id: randomUUID(),
      role: 'system',
      type: 'system',
      content: `任务已从外部包导入：${input.task.name}`,
      timestamp: new Date()
    }
    await appendTaskHistoryRecordWithClient(client, {
      taskId,
      kind: 'message',
      logicalId: createdMessage.id,
      payload: createdMessage,
      trustLevel: 'local'
    })
    for (const message of input.messages) {
      const imported: ChatMessage = {
        id: randomUUID(),
        role: 'system',
        type: 'system',
        content: message.content,
        metadata: {
          provenance: 'imported-history',
          originalRole: message.role as ChatMessage['role'],
          originalType: message.type as ChatMessage['type'],
          ...(typeof message.metadata?.action === 'string'
            ? { originalAction: message.metadata.action }
            : {})
        },
        timestamp: importedTimestamp(message.timestamp)
      }
      await appendTaskHistoryRecordWithClient(client, {
        taskId,
        kind: 'message',
        logicalId: imported.id,
        payload: imported,
        trustLevel: 'imported_untrusted'
      })
    }
    for (const [index, plan] of input.planVersions.entries()) {
      await appendTaskHistoryRecordWithClient(client, {
        taskId,
        kind: 'plan_version',
        payload: {
          version: index + 1,
          content: plan.content,
          author: 'A',
          timestamp: importedTimestamp(plan.timestamp)
        },
        trustLevel: 'imported_untrusted'
      })
    }

    // Preserve the complete original package and its claimed root, but never project imported
    // executions/reviews/approvals into the local trusted arrays or authorization tables.
    await preserveImportedEvidenceWithClient(client, {
      taskId,
      evidenceKind: 'source_bundle',
      value: input.rawPackage,
      claimedRootSha256: integrity.claimedRootSha256,
      internalIntegrity: integrity.internalIntegrity
    })
    const historicalEvidenceCount =
      (Array.isArray(input.rawPackage.executionVersions)
        ? input.rawPackage.executionVersions.length
        : 0) +
      (Array.isArray(input.rawPackage.codeReviews) ? input.rawPackage.codeReviews.length : 0)
    if (
      historicalEvidenceCount > 0 ||
      input.rawPackage.humanApproval ||
      (isRecord(input.rawPackage.task) && input.rawPackage.task.verificationWaiver)
    ) {
      const warning: ChatMessage = {
        id: randomUUID(),
        role: 'system',
        type: 'action',
        content:
          '外部执行、审查、批准或豁免证据已按原件保留，但其信任级别为 imported_untrusted；必须在本机重新授权、执行、验证和审查。',
        timestamp: new Date()
      }
      await appendTaskHistoryRecordWithClient(client, {
        taskId,
        kind: 'message',
        logicalId: warning.id,
        payload: warning,
        trustLevel: 'local'
      })
    }
    await appendTaskAuditEventWithClient(client, {
      taskId,
      eventType: 'task.imported',
      actorType: 'human',
      requestId: input.requestId,
      payload: {
        actorLabel: input.actorLabel,
        sourceBundleSha256: sha256(canonicalJson(input.rawPackage)),
        internalIntegrity: integrity.internalIntegrity,
        claimedRootSha256: integrity.claimedRootSha256 || null,
        trustLevel: 'imported_untrusted',
        importedMessages: input.messages.length,
        importedPlanVersions: input.planVersions.length,
        ignoredTrustedExecutionVersions: Array.isArray(input.rawPackage.executionVersions)
          ? input.rawPackage.executionVersions.length
          : 0,
        ignoredTrustedCodeReviews: Array.isArray(input.rawPackage.codeReviews)
          ? input.rawPackage.codeReviews.length
          : 0,
        autoExecuteForcedOff: true,
        verificationWaiverStripped: true,
        historicalApprovalStripped: true
      }
    })
    return taskId
  })
}
