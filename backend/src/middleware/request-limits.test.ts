import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import request from 'supertest'
import { createContentLengthGate, requestSizeErrorHandler } from './request-limits.js'

function createApp(maxBytes: number, onWrite: () => void = () => undefined) {
  const app = express()
  app.use(createContentLengthGate(maxBytes))
  app.use(express.json({ limit: maxBytes }))
  app.post('/value', (_req, res) => {
    onWrite()
    res.json({ success: true })
  })
  app.use(requestSizeErrorHandler)
  return app
}

describe('request byte limits', () => {
  it('rejects a declared oversized request before parsing', async () => {
    let mutations = 0
    const response = await request(createApp(128, () => mutations++))
      .post('/value')
      .set('Content-Type', 'application/json')
      .set('Content-Length', '1024')
      .send('{}')
      .expect(413)
    assert.equal(response.body.success, false)
    assert.equal(mutations, 0)
  })

  it('returns JSON 413 when chunked parser consumption exceeds the ceiling', async () => {
    let mutations = 0
    const response = await request(createApp(64, () => mutations++))
      .post('/value')
      .set('Content-Type', 'application/json')
      .send({ value: 'x'.repeat(256) })
      .expect(413)
    assert.match(response.body.error, /Request body (?:is too large|exceeds 64 bytes)/)
    assert.equal(mutations, 0)
  })
})
