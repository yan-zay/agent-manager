import { Router, type Request, type Response } from 'express'
import { getRequestId } from '../security/request-context.js'
import {
  MAX_TASK_EVIDENCE_REFERENCES,
  TaskEvidenceReferenceConflictError,
  listTaskEvidenceReferences,
  replaceTaskEvidenceReferences
} from '../services/task-evidence-reference-service.js'
import { getSafeErrorMessage } from '../utils/http.js'
import { isCanonicalPositiveBigIntId } from '../utils/positive-bigint-id.js'
import { error, success } from '../utils/result.js'

export const evidenceReferencesRouter = Router()

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export function isValidEvidenceTaskId(value: string): boolean {
  return isCanonicalPositiveBigIntId(value)
}

export function getEvidenceReferenceIdsValidationError(
  value: unknown,
  taskId: string
): string | undefined {
  if (!Array.isArray(value)) return 'upstreamTaskIds must be an explicit array'
  if (value.length > MAX_TASK_EVIDENCE_REFERENCES) {
    return `upstreamTaskIds may contain at most ${MAX_TASK_EVIDENCE_REFERENCES} entries`
  }
  if (value.some(item => typeof item !== 'string' || !isValidEvidenceTaskId(item))) {
    return 'Every upstreamTaskId must be a positive signed BIGINT string'
  }
  if (new Set(value).size !== value.length) return 'upstreamTaskIds must not contain duplicates'
  if (value.includes(taskId)) return 'A task cannot reference its own evidence'
  return undefined
}

function sendFailure(res: Response, err: unknown, fallback: string): void {
  const status = err instanceof TaskEvidenceReferenceConflictError ? err.statusCode : 500
  res.status(status).json(error(getSafeErrorMessage(err, fallback)))
}

evidenceReferencesRouter.get('/capabilities', (_req: Request, res: Response) => {
  res.json(
    success({
      policyVersion: 'local-accepted-evidence-v1',
      trustSources: ['local_control'],
      acceptedAttestations: ['unsigned_internal'],
      usageScope: 'context_only',
      maxReferencesPerTask: MAX_TASK_EVIDENCE_REFERENCES,
      requirements: {
        declaredTaskDependency: true,
        upstreamCompleted: true,
        localHumanAcceptanceAudit: true,
        completedExecuteRun: true,
        localNormalizedExecutionHistory: true,
        verifiedWorkspaceManifestAndCas: true
      },
      inheritedAuthorities: {
        executionAuthorization: false,
        verificationWaiver: false,
        reviewerApproval: false,
        humanAcceptance: false
      },
      importedUntrustedAccepted: false,
      externalUnsignedAccepted: false
    })
  )
})

/** List only after revalidating the complete acceptance, history, manifest and CAS binding. */
evidenceReferencesRouter.get(
  '/tasks/:taskId/references',
  async (req: Request, res: Response) => {
    const taskId = req.params.taskId as string
    if (!isValidEvidenceTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }
    try {
      res.json(success(await listTaskEvidenceReferences(taskId)))
    } catch (err: unknown) {
      sendFailure(res, err, 'Failed to list task evidence references')
    }
  }
)

/**
 * Atomically replace contextual references. No authority or gate exemption is inherited, and the
 * complete set becomes immutable as soon as an authorization exists or while a run is active.
 */
evidenceReferencesRouter.put(
  '/tasks/:taskId/references',
  async (req: Request, res: Response) => {
    const taskId = req.params.taskId as string
    if (!isValidEvidenceTaskId(taskId)) {
      res.status(400).json(error('Invalid task ID format'))
      return
    }
    if (!isRecord(req.body)) {
      res.status(400).json(error('Request body must be an object'))
      return
    }
    const validationError = getEvidenceReferenceIdsValidationError(
      req.body.upstreamTaskIds,
      taskId
    )
    if (validationError) {
      res.status(400).json(error(validationError))
      return
    }
    try {
      const state = await replaceTaskEvidenceReferences({
        taskId,
        upstreamTaskIds: req.body.upstreamTaskIds as string[],
        actorLabel: 'local-user',
        requestId: getRequestId(res)
      })
      res.json(success(state))
    } catch (err: unknown) {
      sendFailure(res, err, 'Failed to replace task evidence references')
    }
  }
)
