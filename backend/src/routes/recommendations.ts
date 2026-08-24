import { Router } from 'express'
import {
  getHistoricalRecommendations,
  normalizeHistoricalRecommendationRequest
} from '../services/historical-recommendation-service.js'
import {
  getErrorMessage,
  getErrorStatus,
  getSafeErrorMessage
} from '../utils/http.js'
import { error, success } from '../utils/result.js'

export const recommendationsRouter = Router()

/**
 * POST keeps a local repository path out of URL/query logs. The handler is read-only: it only
 * aggregates existing local evidence and never persists or applies its recommendation.
 */
recommendationsRouter.post('/historical', async (req, res) => {
  try {
    const input = normalizeHistoricalRecommendationRequest(req.body)
    res.setHeader('cache-control', 'no-store')
    res.json(success(await getHistoricalRecommendations(input)))
  } catch (err) {
    const status = getErrorStatus(err)
    res
      .status(status)
      .json(
        error(
          status < 500
            ? getErrorMessage(err)
            : getSafeErrorMessage(err, 'Failed to calculate historical recommendations')
        )
      )
  }
})
