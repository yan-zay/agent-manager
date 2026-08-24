import { Router } from 'express'
import { getDeploymentCapabilityReport } from '../services/deployment-capability-service.js'
import { success } from '../utils/result.js'

export const systemRouter = Router()

systemRouter.get('/deployment-capabilities', (_req, res) => {
  res.json(success(getDeploymentCapabilityReport()))
})
