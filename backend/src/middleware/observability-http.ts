import type { NextFunction, Request, Response } from 'express'
import { getRequestId } from '../security/request-context.js'
import { recordOperationalEvent } from '../services/observability/operational-events.js'

function taskIdFromRequest(req: Request): string | undefined {
  const match = req.path.match(/^\/api\/v1\/tasks\/(\d+)(?:\/|$)/)
  return match?.[1]
}

/** Records request outcome and correlation only; URL, headers and bodies are deliberately absent. */
export function observeHttpRequests(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const startedAt = Date.now()
  const taskId = taskIdFromRequest(req)
  res.once('finish', () => {
    void recordOperationalEvent({
      level:
        res.statusCode >= 500
          ? 'error'
          : res.statusCode >= 400
            ? 'warn'
            : 'info',
      eventType: 'http.request_completed',
      requestId: getRequestId(res),
      taskId,
      outcome: res.statusCode >= 400 ? 'failure' : 'success',
      durationMs: Date.now() - startedAt,
      errorCode: res.statusCode >= 400 ? `HTTP_${res.statusCode}` : undefined,
      attributes: {
        method: req.method,
        statusCode: res.statusCode
      }
    })
  })
  next()
}
