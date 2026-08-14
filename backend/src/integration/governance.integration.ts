import '../env.js'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import express from 'express'
import mysql from 'mysql2/promise'
import request from 'supertest'
import { closeDb, initDb, query } from '../db.js'
import { runMigrations } from '../migrate.js'
import { governanceRouter } from '../routes/governance.js'
import { DEFAULT_RISK_POLICY } from '../services/risk-policy-service.js'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required for governance integration tests`)
  return value
}

describe('P1 governance API', () => {
  let admin: mysql.Connection
  let database: string
  let projectRoot: string
  let repository: string
  let previousProjectRoots: string | undefined
  let app: express.Express

  before(async () => {
    const host = required('AI_FACTORY_MYSQL_HOST')
    const port = Number(required('AI_FACTORY_MYSQL_PORT'))
    const user = required('AI_FACTORY_MYSQL_USER')
    const password = required('AI_FACTORY_MYSQL_PASSWORD')
    const source = process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE || required('AI_FACTORY_MYSQL_DATABASE')
    database = `${source.slice(0, 50)}_governance_it`
    if (!/^[A-Za-z0-9_]+_governance_it$/.test(database)) throw new Error('Unsafe integration database')
    admin = await mysql.createConnection({ host, port, user, password })
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``)
    await admin.query(
      `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    )
    initDb({
      host,
      port,
      database,
      user,
      password,
      connectionLimit: 4,
      queueLimit: 20,
      acquireTimeoutMs: 5_000
    })
    await runMigrations()

    projectRoot = await mkdtemp(join(tmpdir(), 'ai-factory-governance-it-'))
    repository = join(projectRoot, 'repository')
    await writeFile(join(projectRoot, 'placeholder'), '', 'utf8')
    await mkdir(repository)
    await writeFile(
      join(repository, 'package.json'),
      JSON.stringify({ scripts: { test: 'node --test' } }),
      'utf8'
    )
    previousProjectRoots = process.env.AI_FACTORY_PROJECT_ROOTS
    process.env.AI_FACTORY_PROJECT_ROOTS = projectRoot

    app = express()
    app.use(express.json())
    app.use('/api/v1/governance', governanceRouter)
  })

  after(async () => {
    await closeDb().catch(() => undefined)
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``).catch(() => undefined)
    await admin.end().catch(() => undefined)
    await rm(projectRoot, { recursive: true, force: true })
    if (previousProjectRoots === undefined) delete process.env.AI_FACTORY_PROJECT_ROOTS
    else process.env.AI_FACTORY_PROJECT_ROOTS = previousProjectRoots
  })

  it('persists immutable policy versions and exposes the active hash', async () => {
    const initial = await request(app).get('/api/v1/governance/risk-policy').expect(200)
    assert.equal(initial.body.data.version, 1)

    const nextPolicy = { ...DEFAULT_RISK_POLICY, maxDirectChangedFiles: 12 }
    const saved = await request(app)
      .put('/api/v1/governance/risk-policy')
      .send({ policy: nextPolicy })
      .expect(200)
    assert.equal(saved.body.data.version, 2)
    assert.equal(saved.body.data.policy.maxDirectChangedFiles, 12)
    assert.match(saved.body.data.policySha256, /^[a-f0-9]{64}$/)

    const active = await request(app).get('/api/v1/governance/risk-policy').expect(200)
    assert.equal(active.body.data.version, 2)
    assert.equal(active.body.data.policySha256, saved.body.data.policySha256)
    const rows = await query<{ version: number; active: number }>(
      'SELECT version, active FROM risk_policy_versions ORDER BY version ASC'
    )
    assert.deepEqual(rows.map(row => [Number(row.version), Boolean(row.active)]), [
      [1, false],
      [2, true]
    ])

    const invalid = await request(app)
      .put('/api/v1/governance/risk-policy')
      .send({ policy: { ...nextPolicy, requireScopedPaths: 'true' } })
      .expect(400)
    assert.equal(invalid.body.error, 'Invalid risk policy')
  })

  it('returns a reasoned risk decision and forces protected paths to human approval', async () => {
    const safe = await request(app)
      .post('/api/v1/governance/risk-assessment')
      .send({
        projectPath: repository,
        pathPolicy: {
          allow: ['src/**'],
          deny: ['**/.env*', '**/*secret*']
        },
        riskContext: {
          expectedPaths: ['src/**'],
          expectedChangedFiles: 4,
          expectedChangedBytes: 16_384
        },
        budget: { estimatedCostUsd: 2, wallClockMs: 60_000, artifactBytes: 1_048_576 },
        requestedDirectExecution: true
      })
      .expect(200)
    assert.equal(safe.body.data.policyVersion, 2)
    assert.equal(safe.body.data.riskLevel, 'low')
    assert.equal(safe.body.data.directExecutionAllowed, true)
    assert.match(safe.body.data.inputSha256, /^[a-f0-9]{64}$/)
    assert.ok(safe.body.data.reasons.length > 0)

    const protectedPath = await request(app)
      .post('/api/v1/governance/risk-assessment')
      .send({
        projectPath: repository,
        pathPolicy: {
          allow: ['backend/schema/**'],
          deny: ['**/.env*', '**/*secret*']
        },
        riskContext: {
          expectedPaths: ['backend/schema/**'],
          expectedChangedFiles: 1,
          expectedChangedBytes: 1024
        },
        budget: { estimatedCostUsd: 2, wallClockMs: 60_000, artifactBytes: 1_048_576 },
        requestedDirectExecution: true
      })
      .expect(200)
    assert.equal(protectedPath.body.data.riskLevel, 'high')
    assert.equal(protectedPath.body.data.directExecutionAllowed, false)
    assert.ok(
      protectedPath.body.data.reasons.some((reason: string) => reason.includes('受保护区域'))
    )
  })

  it('strips unattended authorization and waiver fields from templates at the API boundary', async () => {
    const created = await request(app)
      .post('/api/v1/governance/task-templates')
      .send({
        name: '安全回归模板',
        description: 'API sanitizer regression',
        template: {
          requirement: '补充回归测试',
          pathPolicy: { allow: ['test/**'], deny: [] },
          riskContext: {
            expectedPaths: ['test/**'],
            expectedChangedFiles: 3,
            expectedChangedBytes: 4096
          },
          autoExecute: true,
          directExecutionRiskAccepted: true,
          verificationWaiver: { reason: 'must never survive' }
        }
      })
      .expect(201)
    assert.equal(created.body.data.template.requirement, '补充回归测试')
    assert.equal(created.body.data.template.autoExecute, undefined)
    assert.equal(created.body.data.template.directExecutionRiskAccepted, undefined)
    assert.equal(created.body.data.template.verificationWaiver, undefined)

    const listed = await request(app)
      .get('/api/v1/governance/task-templates?includeDisabled=true')
      .expect(200)
    const persisted = listed.body.data.find((item: { name: string }) => item.name === '安全回归模板')
    assert.ok(persisted)
    assert.equal(persisted.template.autoExecute, undefined)
    assert.equal(persisted.template.verificationWaiver, undefined)
  })
})
