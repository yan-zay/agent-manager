import type { NextFunction, Request, Response } from 'express'

export interface LocalWriteRateLimitOptions {
  windowMs: number
  maximumWrites: number
  now?: () => number
}

/**
 * A bounded, process-local sliding-window limiter for the single loopback control client.
 * It deliberately has no per-IP map: the server only binds loopback, so one fixed queue is
 * sufficient and cannot be grown by attacker-controlled keys.
 */
export function createLocalWriteRateLimiter(options: LocalWriteRateLimitOptions) {
  const timestamps: number[] = []
  const now = options.now ?? Date.now

  if (options.windowMs <= 0 || options.maximumWrites <= 0) {
    throw new Error('Local write rate limits must be positive')
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next()
      return
    }

    const current = now()
    const cutoff = current - options.windowMs
    while (timestamps.length > 0 && timestamps[0] <= cutoff) timestamps.shift()

    if (timestamps.length >= options.maximumWrites) {
      const retryAfterMs = Math.max(1, timestamps[0] + options.windowMs - current)
      res.setHeader('Retry-After', String(Math.ceil(retryAfterMs / 1000)))
      res.status(429).json({ success: false, error: 'Local control write rate limit exceeded' })
      return
    }

    timestamps.push(current)
    next()
  }
}
