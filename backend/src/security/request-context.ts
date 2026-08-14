import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { NextFunction, Request, Response } from 'express'

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
const SECRET_LIKE_REQUEST_ID =
  /(?:^sk-[A-Za-z0-9_-]{6,}|\bBearer\b|(?:token|secret|password|api[-_]?key)[:=_-])/i

export interface RequestCorrelationContext {
  requestId: string
}

const requestContext = new AsyncLocalStorage<RequestCorrelationContext>()

export function sanitizeRequestId(
  value: string | undefined
): string | undefined {
  const candidate = value?.trim()
  return candidate &&
    REQUEST_ID_PATTERN.test(candidate) &&
    !SECRET_LIKE_REQUEST_ID.test(candidate)
    ? candidate
    : undefined
}

export function normalizeRequestId(value: string | undefined): string {
  return sanitizeRequestId(value) ?? randomUUID()
}

/** Adds a non-secret correlation id to every HTTP response and request-local state. */
export function attachRequestContext(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const requestId = normalizeRequestId(req.header('x-request-id'))
  res.locals.requestId = requestId
  res.setHeader('x-request-id', requestId)
  requestContext.run({ requestId }, next)
}

export function getRequestId(res: Response): string {
  const value = res.locals.requestId
  return typeof value === 'string' ? value : 'unknown'
}

/** Correlation that remains available to background promises started by an HTTP request. */
export function getCurrentRequestId(): string | undefined {
  return requestContext.getStore()?.requestId
}
