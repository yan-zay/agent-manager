import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import request from 'supertest'
import {
  attachRequestContext,
  getCurrentRequestId,
  normalizeRequestId
} from './request-context.js'

describe('request context', () => {
  it('preserves a safe caller id and replaces malformed values', () => {
    assert.equal(normalizeRequestId('task:12.retry-1'), 'task:12.retry-1')
    assert.match(normalizeRequestId('contains spaces'), /^[0-9a-f-]{36}$/)
    assert.match(normalizeRequestId('x'.repeat(129)), /^[0-9a-f-]{36}$/)
    assert.match(normalizeRequestId('token=secret123456'), /^[0-9a-f-]{36}$/)
  })

  it('returns the correlation id on the response', async () => {
    const app = express()
    app.use(attachRequestContext)
    app.get('/', async (_req, res) => {
      await new Promise((resolve) => setImmediate(resolve))
      res.json({
        requestId: res.locals.requestId,
        inheritedRequestId: getCurrentRequestId()
      })
    })

    const response = await request(app)
      .get('/')
      .set('x-request-id', 'client-123')
      .expect(200)
    assert.equal(response.headers['x-request-id'], 'client-123')
    assert.equal(response.body.requestId, 'client-123')
    assert.equal(response.body.inheritedRequestId, 'client-123')
  })
})
