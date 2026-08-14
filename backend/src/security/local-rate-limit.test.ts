import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import request from 'supertest'
import { createLocalWriteRateLimiter } from './local-rate-limit.js'

describe('local write rate limiter', () => {
  it('limits writes without consuming capacity for reads', async () => {
    let clock = 1_000
    let mutations = 0
    const app = express()
    app.use(
      createLocalWriteRateLimiter({
        windowMs: 1_000,
        maximumWrites: 2,
        now: () => clock,
      })
    )
    app.get('/', (_req, res) => res.json({ success: true }))
    app.post('/', (_req, res) => {
      mutations++
      res.json({ success: true })
    })

    await request(app).get('/').expect(200)
    await request(app).post('/').expect(200)
    await request(app).post('/').expect(200)
    const limited = await request(app).post('/').expect(429)
    assert.equal(limited.headers['retry-after'], '1')
    assert.equal(mutations, 2)

    clock += 1_001
    await request(app).post('/').expect(200)
    assert.equal(mutations, 3)
  })
})
