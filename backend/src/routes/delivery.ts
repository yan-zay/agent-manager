import { Router, type Request, type Response } from 'express'
import { getRequestId } from '../security/request-context.js'
import {
  DeliveryPreconditionError,
  EXTERNAL_DRAFT_DELIVERY_DISABLED_MESSAGE,
  type PreparedDelivery,
  authorizeDeliveryRequest,
  createDeliveryRequest,
  getDeliveryRequest,
  listDeliveryAuthorizations,
  listTaskDeliveryRequests,
  prepareDraftDelivery,
  rejectExternalDraftDelivery
} from '../services/delivery-service.js'
import { getSafeErrorMessage } from '../utils/http.js'
import { error, success } from '../utils/result.js'

export const deliveryRouter = Router()

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isValidBigIntId(value: string): boolean {
  if (!/^[1-9]\d{0,18}$/.test(value)) return false
  return BigInt(value) <= 9223372036854775807n
}

function targetFromBody(body: Record<string, unknown>): unknown {
  return (
    body.target ?? {
      provider: body.provider,
      repository: body.repository,
      baseBranch: body.baseBranch
    }
  )
}

function assertPreviewEvidenceMatch(
  body: Record<string, unknown>,
  prepared: PreparedDelivery
): void {
  if (
    typeof body.previewEvidenceSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(body.previewEvidenceSha256)
  ) {
    throw new DeliveryPreconditionError(
      'previewEvidenceSha256 from a successful preview is required before preparing a request',
      400
    )
  }
  if (body.previewEvidenceSha256 !== prepared.evidenceSha256) {
    throw new DeliveryPreconditionError(
      'delivery inputs or evidence changed after preview; preview again before preparing',
      409
    )
  }
}

function sendFailure(res: Response, err: unknown, fallback: string): void {
  const status = err instanceof DeliveryPreconditionError ? err.statusCode : 500
  res.status(status).json(error(getSafeErrorMessage(err, fallback)))
}

deliveryRouter.get('/capabilities', (_req: Request, res: Response) => {
  res.json(
    success({
      policyVersion: 'draft-only-v1',
      providers: ['github', 'gitlab'],
      operations: {
        preview: true,
        prepare: true,
        authorize: true,
        publish: false,
        merge: false,
        commit: false,
        forcePush: false,
        deleteBranch: false
      },
      registeredExternalAdapters: [],
      stages: ['preview', 'prepared', 'authorized'],
      note: '本版本只支持预览、持久化准备记录和短期一次性本地授权；未注册真实外部写 adapter，不会 push 或创建 GitHub/GitLab PR/MR。'
    })
  )
})

/** Read-only with respect to GitHub/GitLab: capture and validate a local delivery preview only. */
deliveryRouter.post(
  '/tasks/:taskId/preview',
  async (req: Request, res: Response) => {
    try {
      const taskId = req.params.taskId as string
      if (!isValidBigIntId(taskId)) {
        res.status(400).json(error('Invalid task ID format'))
        return
      }
      if (!isRecord(req.body)) {
        res.status(400).json(error('Request body must be an object'))
        return
      }
      const prepared = await prepareDraftDelivery({
        taskId,
        target: targetFromBody(req.body),
        title: req.body.title,
        body: req.body.body
      })
      res.json(
        success({
          state: 'preview',
          externalWritePerformed: false,
          ...prepared
        })
      )
    } catch (err: unknown) {
      sendFailure(res, err, 'Failed to preview draft delivery')
    }
  }
)

/** Persist a prepared request. This does not grant or perform any external write. */
deliveryRouter.post(
  '/tasks/:taskId/requests',
  async (req: Request, res: Response) => {
    try {
      const taskId = req.params.taskId as string
      if (!isValidBigIntId(taskId)) {
        res.status(400).json(error('Invalid task ID format'))
        return
      }
      if (!isRecord(req.body)) {
        res.status(400).json(error('Request body must be an object'))
        return
      }
      const prepared = await prepareDraftDelivery({
        taskId,
        target: targetFromBody(req.body),
        title: req.body.title,
        body: req.body.body
      })
      assertPreviewEvidenceMatch(req.body, prepared)
      const request = await createDeliveryRequest({
        taskId,
        prepared,
        actorLabel: 'local-user',
        requestId: getRequestId(res)
      })
      res.status(201).json(
        success({
          request,
          externalWritePerformed: false,
          nextStep: prepared.publishability.ready
            ? 'Create a short-lived explicit authorization if external delivery is desired.'
            : 'Resolve publishability blockers, rerun verification/review, and prepare a new request.'
        })
      )
    } catch (err: unknown) {
      sendFailure(res, err, 'Failed to prepare draft delivery request')
    }
  }
)

deliveryRouter.get(
  '/tasks/:taskId/requests',
  async (req: Request, res: Response) => {
    try {
      const taskId = req.params.taskId as string
      if (!isValidBigIntId(taskId)) {
        res.status(400).json(error('Invalid task ID format'))
        return
      }
      res.json(success(await listTaskDeliveryRequests(taskId)))
    } catch (err: unknown) {
      sendFailure(res, err, 'Failed to list draft delivery requests')
    }
  }
)

deliveryRouter.get(
  '/requests/:requestId',
  async (req: Request, res: Response) => {
    try {
      const requestId = req.params.requestId as string
      if (!isValidBigIntId(requestId)) {
        res.status(400).json(error('Invalid delivery request ID format'))
        return
      }
      const request = await getDeliveryRequest(requestId)
      if (!request) {
        res.status(404).json(error('Delivery request not found'))
        return
      }
      const authorizations = await listDeliveryAuthorizations(requestId)
      res.json(success({ request, authorizations }))
    } catch (err: unknown) {
      sendFailure(res, err, 'Failed to get draft delivery request')
    }
  }
)

/**
 * Persist a one-time, short-lived grant for exactly push_branch + create_draft_change_request.
 * The task snapshot/profile/head are re-captured first. Still no external write is performed.
 */
deliveryRouter.post(
  '/requests/:requestId/authorizations',
  async (req: Request, res: Response) => {
    try {
      const requestId = req.params.requestId as string
      if (!isValidBigIntId(requestId)) {
        res.status(400).json(error('Invalid delivery request ID format'))
        return
      }
      if (!isRecord(req.body)) {
        res.status(400).json(error('Request body must be an object'))
        return
      }
      const request = await getDeliveryRequest(requestId)
      if (!request) {
        res.status(404).json(error('Delivery request not found'))
        return
      }
      if (typeof req.body.expiresAt !== 'string') {
        res.status(400).json(error('expiresAt must be an ISO timestamp'))
        return
      }
      const expiresAt = new Date(req.body.expiresAt)
      const current = await prepareDraftDelivery({
        taskId: request.taskId,
        target: request.target,
        title: request.title,
        body: request.body
      })
      const authorization = await authorizeDeliveryRequest({
        deliveryRequest: request,
        current,
        actorLabel: 'local-user',
        requestId: getRequestId(res),
        reason: typeof req.body.reason === 'string' ? req.body.reason : '',
        riskAcknowledged: req.body.riskAcknowledged === true,
        expiresAt
      })
      res.status(201).json(
        success({
          authorization,
          externalWritePerformed: false,
          publishAvailable: false,
          note: '授权已本地持久化，但当前没有注册真实 GitHub/GitLab adapter；授权不会自动触发 push、PR/MR 或 merge。'
        })
      )
    } catch (err: unknown) {
      sendFailure(res, err, 'Failed to authorize draft delivery')
    }
  }
)

/** Explicitly fail closed until the atomic claim/consume and crash-safe outbox protocol exists. */
deliveryRouter.post(
  '/requests/:requestId/publish',
  async (req: Request, res: Response) => {
    const requestId = req.params.requestId as string
    if (!isValidBigIntId(requestId)) {
      res.status(400).json(error('Invalid delivery request ID format'))
      return
    }
    try {
      rejectExternalDraftDelivery()
    } catch (err: unknown) {
      if (err instanceof DeliveryPreconditionError && err.statusCode === 501) {
        res.status(501).json(error(EXTERNAL_DRAFT_DELIVERY_DISABLED_MESSAGE))
        return
      }
      sendFailure(res, err, 'External draft delivery is disabled')
    }
  }
)

export const deliveryRouteInternals = {
  isValidBigIntId,
  targetFromBody,
  assertPreviewEvidenceMatch
}
