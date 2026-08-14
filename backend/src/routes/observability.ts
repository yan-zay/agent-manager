import { Router } from 'express'
import {
  getErrorMessage,
  getErrorStatus,
  parsePositiveInt
} from '../utils/http.js'
import { error, success } from '../utils/result.js'
import {
  getObservabilityMetrics,
  parseMetricsWindowMinutes
} from '../services/observability/metrics-service.js'
import {
  evaluateAndPersistSlo,
  listSloAlerts,
  loadSloConfig,
  saveSloConfig
} from '../services/observability/slo-service.js'

export const observabilityRouter = Router()

observabilityRouter.get('/metrics', async (req, res) => {
  try {
    const windowMinutes = parseMetricsWindowMinutes(req.query.windowMinutes)
    res.json(success(await getObservabilityMetrics(windowMinutes)))
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

observabilityRouter.get('/export', async (req, res) => {
  try {
    const windowMinutes = parseMetricsWindowMinutes(req.query.windowMinutes)
    const payload = await getObservabilityMetrics(windowMinutes)
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader(
      'content-disposition',
      `attachment; filename="observability-${payload.generatedAt.replace(/[:.]/g, '-')}.json"`
    )
    res.send(JSON.stringify({ schemaVersion: 1, ...payload }, null, 2))
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

observabilityRouter.get('/alerts', async (req, res) => {
  try {
    const status = req.query.status
    if (status !== undefined && status !== 'active' && status !== 'resolved') {
      res.status(400).json(error('status must be active or resolved'))
      return
    }
    // An explicit read also evaluates immediately; the periodic evaluator remains authoritative
    // for unattended detection.
    await evaluateAndPersistSlo()
    res.json(
      success(
        await listSloAlerts({
          status: status as 'active' | 'resolved' | undefined,
          limit: parsePositiveInt(req.query.limit, {
            name: 'limit',
            defaultValue: 100,
            max: 500
          })
        })
      )
    )
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

observabilityRouter.get('/slo', async (_req, res) => {
  try {
    res.json(success(await loadSloConfig()))
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

observabilityRouter.put('/slo', async (req, res) => {
  try {
    res.json(success(await saveSloConfig(req.body)))
  } catch (err) {
    res.status(400).json(error(getErrorMessage(err)))
  }
})
