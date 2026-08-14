import { randomBytes, timingSafeEqual } from 'crypto'
import type { NextFunction, Request, Response } from 'express'

const MIN_CONTROL_TOKEN_BYTES = 16

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8')
}

function tokensEqual(actual: string | undefined, expected: string): boolean {
  if (!actual) return false
  const actualBuffer = Buffer.from(actual)
  const expectedBuffer = Buffer.from(expected)
  return (
    actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)
  )
}

function normalizeOrigin(origin: string): string {
  return origin.endsWith('/') ? origin.slice(0, -1) : origin
}

export function isTrustedLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false
  try {
    const parsed = new URL(`http://${hostHeader}`)
    const hostname = parsed.hostname
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  } catch {
    return false
  }
}

export function createControlToken(configuredToken?: string): string {
  if (configuredToken !== undefined) {
    const trimmed = configuredToken.trim()
    if (byteLength(trimmed) < MIN_CONTROL_TOKEN_BYTES) {
      throw new Error(
        `AI_FACTORY_CONTROL_TOKEN must contain at least ${MIN_CONTROL_TOKEN_BYTES} bytes`
      )
    }
    return trimmed
  }

  // Process-local secret. The trusted frontend obtains it through the origin-checked
  // bootstrap endpoint; it is never persisted in browser storage or the database.
  return randomBytes(32).toString('base64url')
}

export function isTrustedControlOrigin(origin: string | undefined, allowedOrigin: string): boolean {
  if (!origin) return false
  return normalizeOrigin(origin) === normalizeOrigin(allowedOrigin)
}

export function extractControlToken(req: Request): string | undefined {
  const headerToken = req.header('x-ai-factory-control-token')?.trim()
  if (headerToken) return headerToken

  const authorization = req.header('authorization')
  if (!authorization) return undefined
  const match = /^Bearer\s+(.+)$/i.exec(authorization)
  return match?.[1]?.trim()
}

export function isValidControlToken(actual: string | undefined, expected: string): boolean {
  return tokensEqual(actual, expected)
}

export interface LocalControlSecurity {
  token: string
  corsOrigin: string
}

export function createControlSessionHandler(security: LocalControlSecurity) {
  return (req: Request, res: Response): void => {
    if (!isTrustedLoopbackHost(req.header('host'))) {
      res.status(403).json({ success: false, error: 'Untrusted control host' })
      return
    }
    if (!isTrustedControlOrigin(req.header('origin'), security.corsOrigin)) {
      res.status(403).json({ success: false, error: 'Untrusted control origin' })
      return
    }

    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Pragma', 'no-cache')
    res.json({
      success: true,
      data: { token: security.token },
    })
  }
}

/**
 * Protect state-changing local-control requests from cross-origin browser requests
 * and accidental unauthenticated clients. This is a loopback control boundary, not
 * an isolation boundary against another process running as the same OS user.
 */
export function requireLocalControl(security: LocalControlSecurity) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isTrustedLoopbackHost(req.header('host'))) {
      res.status(403).json({ success: false, error: 'Untrusted control host' })
      return
    }
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next()
      return
    }

    const origin = req.header('origin')
    if (origin && !isTrustedControlOrigin(origin, security.corsOrigin)) {
      res.status(403).json({ success: false, error: 'Untrusted control origin' })
      return
    }

    if (!isValidControlToken(extractControlToken(req), security.token)) {
      res.status(401).json({ success: false, error: 'A valid local control token is required' })
      return
    }

    next()
  }
}
