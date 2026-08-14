import type { RequestHandler } from 'express'
import { queryOne } from '../../db.js'
import { error, success } from '../../utils/result.js'

export function createLivenessHandler(startedAt = Date.now()): RequestHandler {
  return (_req, res) => {
    res.json(
      success({
        status: 'alive',
        uptimeMs: Math.max(0, Date.now() - startedAt)
      })
    )
  }
}

export function createReadinessHandler(
  isAcceptingTraffic: () => boolean,
  checkDatabase: () => Promise<unknown> = () =>
    queryOne<{ ok: number }>('SELECT 1 AS ok')
): RequestHandler {
  return async (_req, res) => {
    if (!isAcceptingTraffic()) {
      res.status(503).json(error('Service is shutting down'))
      return
    }
    try {
      const database = await checkDatabase()
      if (!database) throw new Error('empty readiness result')
      res.json(success({ status: 'ready', database: 'connected' }))
    } catch {
      res.status(503).json(error('Database is not ready'))
    }
  }
}
