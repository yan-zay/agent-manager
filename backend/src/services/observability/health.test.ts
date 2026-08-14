import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import express from 'express'
import request from 'supertest'
import { createLivenessHandler, createReadinessHandler } from './health.js'

describe('health and readiness probes', () => {
  it('keeps liveness independent from database readiness', async () => {
    const app = express()
    app.get('/health', createLivenessHandler(Date.now() - 50))
    app.get(
      '/ready',
      createReadinessHandler(
        () => true,
        async () => {
          throw new Error('database unavailable')
        }
      )
    )
    const health = await request(app).get('/health').expect(200)
    assert.equal(health.body.data.status, 'alive')
    await request(app).get('/ready').expect(503)
  })

  it('rejects readiness during shutdown and accepts a healthy database', async () => {
    let accepting = true
    const app = express()
    app.get(
      '/ready',
      createReadinessHandler(
        () => accepting,
        async () => ({ ok: 1 })
      )
    )
    await request(app).get('/ready').expect(200)
    accepting = false
    await request(app).get('/ready').expect(503)
  })
})
