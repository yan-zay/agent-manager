import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import express from 'express'
import request from 'supertest'
import { deliveryRouteInternals, deliveryRouter } from './delivery.js'
import type { PreparedDelivery } from '../services/delivery-service.js'

describe('delivery route safety surface', () => {
  it('accepts only positive signed BIGINT identifiers', () => {
    assert.equal(deliveryRouteInternals.isValidBigIntId('1'), true)
    assert.equal(
      deliveryRouteInternals.isValidBigIntId('9223372036854775807'),
      true
    )
    assert.equal(deliveryRouteInternals.isValidBigIntId('0'), false)
    assert.equal(
      deliveryRouteInternals.isValidBigIntId('9223372036854775808'),
      false
    )
    assert.equal(deliveryRouteInternals.isValidBigIntId('1e3'), false)
  })

  it('advertises prepared-only delivery and fails closed on publish', async () => {
    const app = express()
    app.use(express.json())
    app.use('/deliveries', deliveryRouter)

    const capabilities = await request(app)
      .get('/deliveries/capabilities')
      .expect(200)
    assert.equal(capabilities.body.data.operations.preview, true)
    assert.equal(capabilities.body.data.operations.prepare, true)
    assert.equal(capabilities.body.data.operations.authorize, true)
    assert.equal(capabilities.body.data.operations.publish, false)
    assert.equal(capabilities.body.data.operations.merge, false)
    assert.deepEqual(capabilities.body.data.stages, [
      'preview',
      'prepared',
      'authorized'
    ])
    assert.deepEqual(capabilities.body.data.registeredExternalAdapters, [])

    const publish = await request(app)
      .post('/deliveries/requests/7/publish')
      .expect(501)
    assert.match(publish.body.error, /performs no push or GitHub\/GitLab write/)
  })

  it('requires the exact preview evidence hash before a request can be prepared', () => {
    const prepared = { evidenceSha256: 'a'.repeat(64) } as PreparedDelivery
    assert.throws(
      () => deliveryRouteInternals.assertPreviewEvidenceMatch({}, prepared),
      /successful preview is required/
    )
    assert.throws(
      () =>
        deliveryRouteInternals.assertPreviewEvidenceMatch(
          { previewEvidenceSha256: 'b'.repeat(64) },
          prepared
        ),
      /changed after preview/
    )
    assert.doesNotThrow(() =>
      deliveryRouteInternals.assertPreviewEvidenceMatch(
        { previewEvidenceSha256: 'a'.repeat(64) },
        prepared
      )
    )
  })
})
