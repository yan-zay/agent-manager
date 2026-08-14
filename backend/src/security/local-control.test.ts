import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import request from 'supertest'
import {
  createControlSessionHandler,
  createControlToken,
  isTrustedControlOrigin,
  isTrustedLoopbackHost,
  isValidControlToken,
  requireLocalControl,
} from './local-control.js'

describe('local control security', () => {
  it('generates a strong process-local token and rejects short configured tokens', () => {
    assert.ok(createControlToken().length >= 32)
    assert.throws(() => createControlToken('too-short'), /at least 16 bytes/)
    assert.equal(createControlToken('0123456789abcdef'), '0123456789abcdef')
    assert.equal(isValidControlToken('short', '0123456789abcdef'), false)
    assert.equal(isValidControlToken('fedcba9876543210', '0123456789abcdef'), false)
  })

  it('matches only the configured origin', () => {
    assert.equal(isTrustedControlOrigin('http://localhost:5173', 'http://localhost:5173'), true)
    assert.equal(isTrustedControlOrigin('http://localhost:5173/', 'http://localhost:5173'), true)
    assert.equal(isTrustedControlOrigin('http://evil.example', 'http://localhost:5173'), false)
    assert.equal(isTrustedControlOrigin(undefined, 'http://localhost:5173'), false)
  })

  it('accepts only loopback Host headers', () => {
    for (const host of ['localhost:3001', '127.0.0.1:3001', '[::1]:3001']) {
      assert.equal(isTrustedLoopbackHost(host), true, host)
    }
    for (const host of ['evil.example', '192.168.1.10:3001', '', undefined]) {
      assert.equal(isTrustedLoopbackHost(host), false, String(host))
    }
  })

  it('protects writes while leaving reads available', async () => {
    const security = { token: '0123456789abcdef', corsOrigin: 'http://localhost:5173' }
    let mutations = 0
    const app = express()
    app.use(express.json())
    app.get('/api/v1/control-session', createControlSessionHandler(security))
    app.use('/api/v1', requireLocalControl(security))
    app.get('/api/v1/value', (_req, res) => res.json({ success: true }))
    app.post('/api/v1/value', (_req, res) => {
      mutations++
      res.json({ success: true })
    })

    await request(app).get('/api/v1/value').expect(200)
    await request(app).post('/api/v1/value').expect(401)
    assert.equal(mutations, 0)
    await request(app)
      .post('/api/v1/value')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('value=cross-origin-form')
      .expect(401)
    assert.equal(mutations, 0)
    await request(app)
      .post('/api/v1/value')
      .set('Origin', 'http://evil.example')
      .set('x-ai-factory-control-token', security.token)
      .expect(403)
    assert.equal(mutations, 0)
    await request(app)
      .post('/api/v1/value')
      .set('Origin', security.corsOrigin)
      .set('x-ai-factory-control-token', security.token)
      .expect(200)
    assert.equal(mutations, 1)
    await request(app)
      .post('/api/v1/value')
      .set('Origin', security.corsOrigin)
      .set('Authorization', `Bearer ${security.token}`)
      .expect(200)
    assert.equal(mutations, 2)
    await request(app)
      .post('/api/v1/value')
      .set('Host', 'evil.example')
      .set('Origin', security.corsOrigin)
      .set('x-ai-factory-control-token', security.token)
      .expect(403)
    assert.equal(mutations, 2)
  })

  it('exposes the bootstrap token only to the trusted origin', async () => {
    const security = { token: '0123456789abcdef', corsOrigin: 'http://localhost:5173' }
    const app = express()
    app.get('/api/v1/control-session', createControlSessionHandler(security))

    await request(app).get('/api/v1/control-session').expect(403)
    const response = await request(app)
      .get('/api/v1/control-session')
      .set('Origin', security.corsOrigin)
      .expect(200)
    assert.equal(response.body.data.token, security.token)
  })
})
