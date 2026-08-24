import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import request from 'supertest'
import { requireLocalControl } from '../security/local-control.js'
import { getDeploymentCapabilityReport } from '../services/deployment-capability-service.js'
import { systemRouter } from './system.js'

const security = {
  token: '0123456789abcdef',
  corsOrigin: 'http://localhost:5173'
}

function createApp() {
  const app = express()
  app.use('/api/v1', requireLocalControl(security))
  app.use('/api/v1/system', systemRouter)
  return app
}

describe('system deployment capabilities route', () => {
  it('returns the read-only capability report on loopback', async () => {
    const response = await request(createApp())
      .get('/api/v1/system/deployment-capabilities')
      .expect(200)

    assert.deepEqual(response.body, {
      success: true,
      data: getDeploymentCapabilityReport()
    })
  })

  it('keeps the loopback Host boundary for the read endpoint', async () => {
    const response = await request(createApp())
      .get('/api/v1/system/deployment-capabilities')
      .set('Host', 'manager.example')
      .expect(403)

    assert.deepEqual(response.body, {
      success: false,
      error: 'Untrusted control host'
    })
  })

  it('does not expose an authenticated mutation route', async () => {
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      await request(createApp())
        [method]('/api/v1/system/deployment-capabilities')
        .set('Origin', security.corsOrigin)
        .set('x-ai-factory-control-token', security.token)
        .send({ mode: 'multi_instance' })
        .expect(404)
    }
  })
})
