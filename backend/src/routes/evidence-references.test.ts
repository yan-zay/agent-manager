import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import express from 'express'
import request from 'supertest'
import {
  evidenceReferencesRouter,
  getEvidenceReferenceIdsValidationError,
  isValidEvidenceTaskId
} from './evidence-references.js'

describe('evidence reference routes', () => {
  it('keeps capability semantics context-only and rejects imported/external trust promotion', async () => {
    const app = express()
    app.use(express.json())
    app.use('/evidence', evidenceReferencesRouter)

    const response = await request(app).get('/evidence/capabilities').expect(200)
    assert.equal(response.body.data.policyVersion, 'local-accepted-evidence-v1')
    assert.equal(response.body.data.usageScope, 'context_only')
    assert.equal(response.body.data.importedUntrustedAccepted, false)
    assert.equal(response.body.data.externalUnsignedAccepted, false)
    assert.deepEqual(response.body.data.inheritedAuthorities, {
      executionAuthorization: false,
      verificationWaiver: false,
      reviewerApproval: false,
      humanAcceptance: false
    })
  })

  it('treats task IDs as signed BIGINT strings without Number coercion', () => {
    assert.equal(isValidEvidenceTaskId('1'), true)
    assert.equal(isValidEvidenceTaskId('9007199254740993'), true)
    assert.equal(isValidEvidenceTaskId('9223372036854775807'), true)
    assert.equal(isValidEvidenceTaskId('9223372036854775808'), false)
    assert.equal(isValidEvidenceTaskId('01'), false)
    assert.equal(isValidEvidenceTaskId('-1'), false)
  })

  it('requires an explicit, unique dependency selection and rejects self references', () => {
    assert.match(getEvidenceReferenceIdsValidationError(undefined, '7') || '', /explicit array/)
    assert.match(getEvidenceReferenceIdsValidationError(['2', '2'], '7') || '', /duplicates/)
    assert.match(getEvidenceReferenceIdsValidationError(['7'], '7') || '', /own evidence/)
    assert.equal(getEvidenceReferenceIdsValidationError(['2', '9007199254740993'], '7'), undefined)
  })

  it('rejects malformed route input before any database access', async () => {
    const app = express()
    app.use(express.json())
    app.use('/evidence', evidenceReferencesRouter)

    await request(app).get('/evidence/tasks/01/references').expect(400)
    await request(app)
      .put('/evidence/tasks/7/references')
      .send({ upstreamTaskIds: ['7'] })
      .expect(400)
    await request(app)
      .put('/evidence/tasks/7/references')
      .send({ upstreamTaskIds: [2] })
      .expect(400)
  })
})
