import '../env.js'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import express from 'express'
import mysql from 'mysql2/promise'
import request from 'supertest'
import { closeDb, initDb, query } from '../db.js'
import { runMigrations } from '../migrate.js'
import { governanceRouter } from '../routes/governance.js'
import {
  BUILTIN_GOVERNANCE_PACKS,
  GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
  GOVERNANCE_PACK_EXPORT_SCHEMA,
  GOVERNANCE_PACK_RELAXATION_CONFIRMATION,
  ensureBuiltinGovernancePacks
} from '../services/governance-pack-service.js'
import {
  DEFAULT_RISK_POLICY,
  saveRiskPolicy,
  sha256Json
} from '../services/risk-policy-service.js'
import { saveVerificationProfile } from '../services/verification-baseline-service.js'
import {
  createIntegrationFixture,
  integrationDatabaseName,
  removeIntegrationFixture
} from './integration-fixture.js'

function required(name: string): string {
  const value = process.env[name]
  if (!value)
    throw new Error(`${name} is required for governance pack integration tests`)
  return value
}

describe('governance pack candidate and activation lifecycle', () => {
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
    database = integrationDatabaseName('governance_packs')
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
    await ensureBuiltinGovernancePacks()

    projectRoot = await createIntegrationFixture('governance_packs')
    repository = join(projectRoot, 'repository')
    await mkdir(repository)
    await writeFile(
      join(repository, 'package.json'),
      JSON.stringify({
        scripts: { test: 'node --test', build: 'tsc', lint: 'eslint .' }
      }),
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
    await admin
      .query(`DROP DATABASE IF EXISTS \`${database}\``)
      .catch(() => undefined)
    await admin.end().catch(() => undefined)
    await removeIntegrationFixture(projectRoot)
    if (previousProjectRoots === undefined)
      delete process.env.AI_FACTORY_PROJECT_ROOTS
    else process.env.AI_FACTORY_PROJECT_ROOTS = previousProjectRoots
  })

  it('keeps imports inactive and binds explicit activation to hash, target, and relaxations', async () => {
    const catalog = await request(app)
      .get('/api/v1/governance/packs')
      .expect(200)
    assert.equal(catalog.body.data.length, BUILTIN_GOVERNANCE_PACKS.length)
    assert.ok(
      catalog.body.data.every(
        (pack: { source: string }) => pack.source === 'builtin'
      )
    )

    const activeIndex = await query<{
      COLUMN_NAME: string
      SEQ_IN_INDEX: string | number
      NON_UNIQUE: string | number
    }>(
      `SELECT COLUMN_NAME, SEQ_IN_INDEX, NON_UNIQUE
         FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'governance_pack_activations'
          AND INDEX_NAME = 'uq_governance_pack_active_target'
        ORDER BY SEQ_IN_INDEX`
    )
    assert.deepEqual(
      activeIndex.map((row) => row.COLUMN_NAME),
      ['target_kind', 'active_target_guard']
    )
    assert.ok(activeIndex.every((row) => Number(row.NON_UNIQUE) === 0))

    const manifest = structuredClone(BUILTIN_GOVERNANCE_PACKS[1])
    manifest.packKey = 'integration/node-standard'
    const imported = await request(app)
      .post('/api/v1/governance/packs/import')
      .send({
        schemaVersion: GOVERNANCE_PACK_EXPORT_SCHEMA,
        manifestSha256: sha256Json(manifest),
        manifest
      })
      .expect(201)
    assert.equal(imported.body.data.source, 'imported_untrusted')
    const packId = imported.body.data.id as string

    assert.equal(
      Number(
        (
          await query<{ count: string | number }>(
            'SELECT COUNT(*) AS count FROM governance_pack_activations'
          )
        )[0].count
      ),
      0
    )
    assert.equal(
      Number(
        (
          await query<{ count: string | number }>(
            'SELECT COUNT(*) AS count FROM verification_profiles'
          )
        )[0].count
      ),
      0
    )

    const impact = await request(app)
      .get(`/api/v1/governance/packs/${packId}/impact`)
      .query({ projectPath: repository })
    assert.equal(impact.status, 200, JSON.stringify(impact.body))
    assert.equal(impact.body.data.importedDisposition, 'candidate_only')
    assert.equal(impact.body.data.requiresRelaxationConfirmation, false)
    assert.equal(impact.body.data.activationReady, true)
    assert.match(impact.body.data.impactSha256, /^[0-9a-f]{64}$/)
    assert.deepEqual(impact.body.data.inheritedAuthorities, {
      directExecution: false,
      verificationWaiver: false,
      taskAuthorization: false
    })

    await request(app)
      .post(`/api/v1/governance/packs/${packId}/activate`)
      .send({
        confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
        expectedManifestSha256: imported.body.data.manifestSha256,
        expectedImpactSha256: impact.body.data.impactSha256,
        reason: '未知权限字段必须被拒绝而不是静默忽略',
        projectPath: repository,
        autoExecute: true
      })
      .expect(400)

    await request(app)
      .post(`/api/v1/governance/packs/${packId}/activate`)
      .send({
        confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
        expectedManifestSha256: '0'.repeat(64),
        expectedImpactSha256: impact.body.data.impactSha256,
        reason: '故意使用错误哈希验证事务回滚',
        projectPath: repository
      })
      .expect(400)
    assert.equal(
      Number(
        (
          await query<{ count: string | number }>(
            'SELECT COUNT(*) AS count FROM verification_profiles'
          )
        )[0].count
      ),
      0
    )

    await saveVerificationProfile(
      repository,
      'Profile metadata changed after preview',
      (manifest.payload as { commands: unknown }).commands
    )
    await request(app)
      .post(`/api/v1/governance/packs/${packId}/activate`)
      .send({
        confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
        expectedManifestSha256: imported.body.data.manifestSha256,
        expectedImpactSha256: impact.body.data.impactSha256,
        reason: '命令相同但 Profile 来源与版本变化后旧 impact 必须失效',
        projectPath: repository
      })
      .expect(400)
    const refreshedImpact = await request(app)
      .get(`/api/v1/governance/packs/${packId}/impact`)
      .query({ projectPath: repository })
      .expect(200)
    assert.notEqual(
      refreshedImpact.body.data.currentGateSha256,
      impact.body.data.currentGateSha256
    )

    const activated = await request(app)
      .post(`/api/v1/governance/packs/${packId}/activate`)
      .send({
        confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
        expectedManifestSha256: imported.body.data.manifestSha256,
        expectedImpactSha256: refreshedImpact.body.data.impactSha256,
        reason: '本机人工确认 Node 标准验证门禁',
        projectPath: repository
      })
      .expect(201)
    assert.match(activated.body.data.targetKeySha256, /^[0-9a-f]{64}$/)
    assert.deepEqual(activated.body.data.relaxations, [])
    assert.equal(
      activated.body.data.expectedImpactSha256,
      refreshedImpact.body.data.impactSha256
    )
    assert.equal(
      activated.body.data.previousGateSha256,
      refreshedImpact.body.data.currentGateSha256
    )
    assert.equal(
      activated.body.data.appliedPayloadSha256,
      sha256Json(manifest.payload)
    )

    await saveVerificationProfile(
      repository,
      'Manual profile supersedes pack ownership',
      (manifest.payload as { commands: unknown }).commands
    )
    const supersededByProfileSave = await query<{
      active: string | number
      superseded_at: Date | string | null
    }>(
      `SELECT active, superseded_at FROM governance_pack_activations
        WHERE id = ?`,
      [activated.body.data.id]
    )
    assert.equal(Boolean(supersededByProfileSave[0].active), false)
    assert.ok(supersededByProfileSave[0].superseded_at)

    const weaker = structuredClone(BUILTIN_GOVERNANCE_PACKS[1])
    weaker.packKey = 'integration/node-test-only'
    weaker.payload = {
      profileName: 'Pack: Node test only',
      commands: [
        {
          name: 'npm test',
          command: 'npm test',
          required: true,
          timeout: 120000
        }
      ]
    }
    const weakerImport = await request(app)
      .post('/api/v1/governance/packs/import')
      .send({
        schemaVersion: GOVERNANCE_PACK_EXPORT_SCHEMA,
        manifestSha256: sha256Json(weaker),
        manifest: weaker
      })
      .expect(201)
    const weakerImpact = await request(app)
      .get(`/api/v1/governance/packs/${weakerImport.body.data.id}/impact`)
      .query({ projectPath: repository })
      .expect(200)
    assert.equal(weakerImpact.body.data.requiresRelaxationConfirmation, true)
    assert.equal(weakerImpact.body.data.relaxations.length, 2)

    await request(app)
      .post(`/api/v1/governance/packs/${weakerImport.body.data.id}/activate`)
      .send({
        confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
        expectedManifestSha256: weakerImport.body.data.manifestSha256,
        expectedImpactSha256: weakerImpact.body.data.impactSha256,
        reason: '验证缺少放宽确认时必须拒绝',
        projectPath: repository
      })
      .expect(400)

    const relaxed = await request(app)
      .post(`/api/v1/governance/packs/${weakerImport.body.data.id}/activate`)
      .send({
        confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
        relaxationConfirmation: GOVERNANCE_PACK_RELAXATION_CONFIRMATION,
        expectedManifestSha256: weakerImport.body.data.manifestSha256,
        expectedImpactSha256: weakerImpact.body.data.impactSha256,
        reason: '本机人工确认移除 build 与 lint required gate',
        projectPath: repository
      })
      .expect(201)
    assert.equal(relaxed.body.data.relaxationConfirmed, true)
    assert.equal(relaxed.body.data.relaxations.length, 2)

    const rows = await query<{
      target_key: string
      target_key_sha256: string
      active: number
      relaxation_confirmed: number
    }>(
      `SELECT target_key, target_key_sha256, active, relaxation_confirmed
       FROM governance_pack_activations ORDER BY id`
    )
    assert.equal(rows.length, 2)
    assert.deepEqual(
      rows.map((row) => Boolean(row.active)),
      [false, true]
    )
    assert.equal(Boolean(rows[1].relaxation_confirmed), true)
    assert.match(rows[1].target_key_sha256, /^[0-9a-f]{64}$/)
    assert.equal(rows[0].target_key, rows[1].target_key)

    const concurrentImpact = await request(app)
      .get(`/api/v1/governance/packs/${packId}/impact`)
      .query({ projectPath: repository })
      .expect(200)
    const concurrentBody = {
      confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
      expectedManifestSha256: imported.body.data.manifestSha256,
      expectedImpactSha256: concurrentImpact.body.data.impactSha256,
      reason: '并发激活必须只有已复算当前门禁的请求成功',
      projectPath: repository
    }
    const concurrent = await Promise.all([
      request(app)
        .post(`/api/v1/governance/packs/${packId}/activate`)
        .send(concurrentBody),
      request(app)
        .post(`/api/v1/governance/packs/${packId}/activate`)
        .send(concurrentBody)
    ])
    assert.deepEqual(
      concurrent.map((response) => response.status).sort(),
      [201, 400]
    )
    assert.equal(
      concurrent.find((response) => response.status === 400)?.body.error,
      'Governance pack activation failed'
    )
    const activeRows = await query<{ count: string | number }>(
      'SELECT COUNT(*) AS count FROM governance_pack_activations WHERE active = 1'
    )
    assert.equal(Number(activeRows[0].count), 1)

    const raceImpact = await request(app)
      .get(`/api/v1/governance/packs/${weakerImport.body.data.id}/impact`)
      .query({ projectPath: repository })
      .expect(200)
    const [racedActivation] = await Promise.all([
      request(app)
        .post(`/api/v1/governance/packs/${weakerImport.body.data.id}/activate`)
        .send({
          confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
          relaxationConfirmation: GOVERNANCE_PACK_RELAXATION_CONFIRMATION,
          expectedManifestSha256: weakerImport.body.data.manifestSha256,
          expectedImpactSha256: raceImpact.body.data.impactSha256,
          reason: '与本地人工 Profile 保存并发时仍须保持单一所有者',
          projectPath: repository
        }),
      saveVerificationProfile(repository, 'Manual concurrent winner', [
        {
          name: 'manual lint',
          command: 'npm run lint',
          required: true,
          timeout: 120000
        }
      ])
    ])
    assert.ok([201, 400].includes(racedActivation.status))
    const racedProfile = await query<{ name: string }>(
      'SELECT name FROM verification_profiles WHERE project_path = ?',
      [repository]
    )
    assert.equal(racedProfile[0].name, 'Manual concurrent winner')
    const racedActive = await query<{ count: string | number }>(
      `SELECT COUNT(*) AS count FROM governance_pack_activations
        WHERE target_kind = 'repository' AND target_key = ? AND active = 1`,
      [repository]
    )
    assert.equal(Number(racedActive[0].count), 0)

    const riskPack = catalog.body.data.find(
      (pack: { kind: string }) => pack.kind === 'risk_policy'
    )
    assert.ok(riskPack)
    const riskImpact = await request(app)
      .get(`/api/v1/governance/packs/${riskPack.id}/impact`)
      .expect(200)
    const activatedRisk = await request(app)
      .post(`/api/v1/governance/packs/${riskPack.id}/activate`)
      .send({
        confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
        expectedManifestSha256: riskPack.manifestSha256,
        expectedImpactSha256: riskImpact.body.data.impactSha256,
        reason: '本机人工确认默认风险策略治理门禁'
      })
      .expect(201)
    assert.equal(activatedRisk.body.data.targetKind, 'global')
    assert.equal(
      activatedRisk.body.data.appliedPayloadSha256,
      sha256Json(riskPack.manifest.payload)
    )

    await saveRiskPolicy(
      { ...DEFAULT_RISK_POLICY, maxDirectChangedFiles: 49 },
      'local-user'
    )
    const supersededByPolicySave = await query<{
      active: string | number
      superseded_at: Date | string | null
    }>(
      `SELECT active, superseded_at FROM governance_pack_activations
        WHERE id = ?`,
      [activatedRisk.body.data.id]
    )
    assert.equal(Boolean(supersededByPolicySave[0].active), false)
    assert.ok(supersededByPolicySave[0].superseded_at)

    const activationLedger = await request(app)
      .get('/api/v1/governance/pack-activations')
      .expect(200)
    const firstActivation = activationLedger.body.data.find(
      (entry: { id: string }) => entry.id === activated.body.data.id
    )
    assert.equal(
      firstActivation.expectedImpactSha256,
      activated.body.data.expectedImpactSha256
    )
    assert.equal(
      firstActivation.previousGateSha256,
      activated.body.data.previousGateSha256
    )

    await query(
      `UPDATE governance_pack_activations SET expected_impact_sha256 = ? WHERE id = ?`,
      ['0'.repeat(64), activated.body.data.id]
    )
    await request(app).get('/api/v1/governance/pack-activations').expect(400)
  })
})
