import '../env.js'
import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  readFileSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import mysql from 'mysql2/promise'
import { closeDb, execute, initDb, queryOne } from '../db.js'
import { runMigrations } from '../migrate.js'
import { CodexAdapter } from '../services/agent/codex-adapter.js'
import { canonicalizeProjectLeasePath } from '../services/durable-run-lease-service.js'
import { AgentOrchestrator } from '../services/session/agent-orchestrator.js'
import {
  SessionManager,
  type AcceptanceCheckpointInput
} from '../services/session/session-manager.js'
import { listTaskAuditEvents } from '../services/task-audit-service.js'
import {
  listTaskVerificationBaselines,
  reconcileVerificationProfilePaths,
  saveVerificationProfile,
  verifyVerificationComparison
} from '../services/verification-baseline-service.js'
import { getDefaultTaskResourceBudget } from '../services/task-resource-budget-service.js'
import { evaluateRiskPolicy, getActiveRiskPolicy } from '../services/risk-policy-service.js'
import {
  createIntegrationFixtureSync,
  removeIntegrationFixtureSync,
  trustedKernelDatabaseName
} from './integration-fixture.js'

const database = trustedKernelDatabaseName()
const workRoot = createIntegrationFixtureSync('trusted_kernel')
const fakeCliLog = join(workRoot, 'fake-cli.jsonl')
const artifactRoot = join(workRoot, 'artifacts')
const previousArtifactRoot = process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
let manager: SessionManager

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function requiredEnvironment(): {
  host: string
  port: number
  user: string
  password: string
} {
  const host = process.env.AI_FACTORY_MYSQL_HOST || ''
  const port = Number(process.env.AI_FACTORY_MYSQL_PORT)
  const user = process.env.AI_FACTORY_MYSQL_USER || ''
  const password = process.env.AI_FACTORY_MYSQL_PASSWORD || ''
  if (!host || !Number.isInteger(port) || port < 1 || !user || !password) {
    throw new Error(
      'trusted-kernel integration requires explicit MySQL connection variables'
    )
  }
  if (!/^[A-Za-z0-9_]+_trusted_kernel$/.test(database))
    throw new Error('Unsafe trusted-kernel integration database')
  return { host, port, user, password }
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function createRepository(name: string): string {
  const repository = join(workRoot, name)
  execFileSync('git', ['init', '-b', 'main', repository], { stdio: 'ignore' })
  git(repository, 'config', 'user.email', 'trusted-kernel@example.invalid')
  git(repository, 'config', 'user.name', 'Trusted Kernel Test')
  writeFileSync(
    join(repository, 'package.json'),
    JSON.stringify(
      { private: true, scripts: { test: 'node verify.cjs' } },
      null,
      2
    ),
    'utf8'
  )
  writeFileSync(
    join(repository, 'verify.cjs'),
    "const fs=require('node:fs'); if(!fs.existsSync('feature.txt')) process.exit(1)\n",
    'utf8'
  )
  git(repository, 'add', 'package.json', 'verify.cjs')
  git(repository, 'commit', '-m', 'initial fixture')
  return repository
}

function createFakeCodexCli(): string {
  const implementation = join(workRoot, 'fake-codex.cjs')
  writeFileSync(
    implementation,
    `const fs = require('node:fs')
const crypto = require('node:crypto')
let prompt = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { prompt += chunk })
process.stdin.on('end', () => {
  const args = process.argv.slice(2)
  const sandboxIndex = args.indexOf('--sandbox')
  const sandbox = sandboxIndex >= 0 ? args[sandboxIndex + 1] : 'missing'
  fs.appendFileSync(process.env.AI_FACTORY_FAKE_CLI_LOG, JSON.stringify({ sandbox, promptSha256: crypto.createHash('sha256').update(prompt).digest('hex') }) + '\\n')
  let message = 'fake agent response'
  if (sandbox === 'workspace-write' && prompt.includes('当前任务分支执行开发')) {
    if (prompt.includes('RISK_OVERSIZE_FIXTURE')) {
      fs.writeFileSync('feature.txt', crypto.randomBytes(3 * 1024 * 1024))
      message = '已写入大型 feature.txt；聚焦验证未运行，等待控制面 Verification Profile。'
    } else if (prompt.includes('RISK_PROTECTED_PATH_FIXTURE')) {
      fs.mkdirSync('backend/schema', { recursive: true })
      fs.writeFileSync('backend/schema/observed.sql', 'SELECT 1;\\n', 'utf8')
      message = '已写入受保护 schema 路径；聚焦验证未运行，等待控制面 Verification Profile。'
    } else {
      fs.writeFileSync('feature.txt', 'trusted-kernel-change\\n', 'utf8')
      message = '已写入 feature.txt；聚焦验证未运行，等待控制面 Verification Profile。'
    }
  } else if (prompt.includes('最终执行总结')) {
    message = '实际变更：feature.txt；控制面验证和 B/C 审查证据见任务记录；尚未经人工最终验收。'
  } else if (prompt.includes('## 代码变更 (Diff)') || prompt.includes('目标结构')) {
    message = JSON.stringify({ issues: [], suggestions: [], overallAssessment: '同一快照证据完整，无阻断问题' })
  }
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'fake-thread-' + Date.now() }))
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: message } }))
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } }))
})
`,
    'utf8'
  )

  if (process.platform === 'win32') {
    const wrapper = join(workRoot, 'fake-codex.cmd')
    writeFileSync(
      wrapper,
      `@echo off\r\n"${process.execPath}" "${implementation}" %*\r\n`,
      'utf8'
    )
    return wrapper
  }
  const wrapper = join(workRoot, 'fake-codex')
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec "${process.execPath}" "${implementation}" "$@"\n`,
    'utf8'
  )
  chmodSync(wrapper, 0o700)
  return wrapper
}

async function createExecutionReadyTask(
  repository: string,
  directExecution: boolean,
  riskFixture?: 'oversize' | 'protected-path',
  sessionManager: SessionManager = manager
): Promise<{ taskId: string; expectedStatus: 'plan_ready' | 'approved' }> {
  const plan =
    '## Complete plan\nCreate feature.txt and verify it with npm test.'
  const defaults = getDefaultTaskResourceBudget()
  const riskDecision = evaluateRiskPolicy(await getActiveRiskPolicy(), {
    repositoryPath: repository,
    pathPolicy: { allow: ['feature.txt'], deny: [] },
    riskContext: {
      expectedPaths: ['feature.txt'],
      expectedChangedFiles: 1,
      expectedChangedBytes: 4096
    },
    verificationCommandCount: 1,
    hasVerificationWaiver: false,
    budget: {
      estimatedCostUsd: Math.min(defaults.estimatedCostUsd, 10),
      wallClockMs: Math.min(defaults.wallClockMs, 60 * 60 * 1000),
      artifactBytes: Math.min(defaults.artifactBytes, 50 * 1024 * 1024)
    },
    requestedDirectExecution: directExecution
  })
  const task = await sessionManager.createTask(
    directExecution ? 'direct integration' : 'manual integration',
    riskFixture === 'oversize'
      ? 'Create RISK_OVERSIZE_FIXTURE for observed risk enforcement'
      : riskFixture === 'protected-path'
        ? 'Create RISK_PROTECTED_PATH_FIXTURE for observed risk enforcement'
        : 'Create a deterministic feature fixture',
    undefined,
    directExecution,
    false,
    false,
    'trusted-kernel',
    repository,
    'main',
    { allow: ['feature.txt'], deny: [] },
    null,
    {
      requestId: `integration:create:${directExecution}`,
      actorLabel: 'trusted-kernel-test',
      directExecutionRiskAccepted: directExecution,
      source: 'api',
      riskDecision
    }
  )
  await sessionManager.saveFinalPlan(task.id, {
    content: plan,
    adoptedSuggestions: [],
    rejectedSuggestions: []
  })
  assert.equal(
    await sessionManager.transitionStatus(task.id, ['planning'], 'plan_ready'),
    true
  )
  if (directExecution) {
    await sessionManager.recordDirectExecutionPlanGrant(
      task.id,
      plan,
      `integration:grant:${task.id}`,
      'human'
    )
  } else {
    assert.equal(
      await sessionManager.saveHumanApproval(
        task.id,
        { approved: true, timestamp: new Date() },
        {
          requestId: `integration:approve:${task.id}`,
          actorLabel: 'trusted-kernel-test',
          planContent: plan
        }
      ),
      true
    )
  }
  const expectedStatus = directExecution ? 'plan_ready' : 'approved'
  return { taskId: task.id, expectedStatus }
}

async function createAuthorizedTask(
  repository: string,
  directExecution: boolean,
  sessionManager: SessionManager = manager
): Promise<{ taskId: string; runId: string }> {
  const { taskId, expectedStatus } = await createExecutionReadyTask(
    repository,
    directExecution,
    undefined,
    sessionManager
  )
  const runId = await sessionManager.admitTaskRun(taskId, 'execute', 'A', {
    transitionFrom: [expectedStatus],
    requestId: `integration:admit:${taskId}`
  })
  return { taskId, runId }
}

async function runFlow(
  repository: string,
  directExecution: boolean,
  cliPath: string,
  options: {
    beforeHumanAcceptance?: (taskId: string) => Promise<void>
    expectHumanAcceptance?: boolean
  } = {},
  sessionManager: SessionManager = manager
): Promise<void> {
  const { taskId, runId } = await createAuthorizedTask(
    repository,
    directExecution,
    sessionManager
  )
  const orchestrator = new AgentOrchestrator(
    { maxExecutionIterations: 1 },
    sessionManager
  )
  orchestrator.registerAgent(
    new CodexAdapter('A', cliPath, 'gpt-5.6-sol', {
      reasoningEffort: 'xhigh',
      serviceTier: 'fast'
    })
  )
  for (const role of ['B', 'C'] as const) {
    orchestrator.registerAgent(
      new CodexAdapter(role, cliPath, 'gpt-5.6-terra', {
        reasoningEffort: 'xhigh',
        serviceTier: 'default'
      })
    )
  }

  orchestrator.reserveDevelopmentRun(taskId, repository)
  await orchestrator.runReservedDevelopmentLoop(taskId, undefined, runId)
  const completed = await sessionManager.getTask(taskId)
  assert.equal(
    completed?.status,
    'awaiting_acceptance',
    completed?.messages
      .slice(-6)
      .map(message => `${message.role}: ${message.content}`)
      .join('\n')
  )
  const version = completed?.executionVersions.at(-1)
  assert.match(version?.workspaceSnapshotId || '', /^sha256:[a-f0-9]{64}$/)
  assert.ok(
    version?.verificationResults?.some(
      (result) => result.required && result.passed
    )
  )
  assert.ok(
    version?.verificationResults?.every(
      (result) => result.workspaceSnapshotId === version.workspaceSnapshotId
    )
  )
  const baselines = await listTaskVerificationBaselines(taskId)
  assert.equal(baselines.length, 1)
  assert.equal(baselines[0].baseCommit, completed?.baseCommit)
  assert.match(baselines[0].workspaceSnapshotId, /^sha256:[a-f0-9]{64}$/)
  assert.ok(
    version?.verificationResults?.every(result => verifyVerificationComparison(result))
  )
  const currentReviews = completed?.codeReviews.filter(
    (review) =>
      review.runId === version?.runId &&
      review.workspaceSnapshotId === version?.workspaceSnapshotId &&
      !review.invalidatedAt
  )
  assert.deepEqual(
    [...new Set(currentReviews?.map((review) => review.agent))].sort(),
    ['B', 'C']
  )
  const runs = await sessionManager.getTaskRuns(taskId)
  const executeRun = runs.find((run) => run.runType === 'execute')
  assert.equal(executeRun?.status, 'completed')
  assert.ok(executeRun?.authorizationId)
  const effectiveAgentConfig = executeRun?.configSnapshot?.effectiveAgentConfig as
    | Array<Record<string, unknown> & { providerContract?: Record<string, unknown> }>
    | undefined
  assert.equal(effectiveAgentConfig?.length, 3)
  for (const entry of effectiveAgentConfig || []) {
    assert.equal(entry.providerContract?.contract, 'ai-factory.agent-harness/v1')
    assert.equal(entry.providerContract?.providerId, entry.provider)
    assert.equal(entry.providerContract?.adapterVersion, '1.0.0')
    assert.match(String(entry.providerContract?.manifestSha256 || ''), /^[a-f0-9]{64}$/)
  }
  assert.deepEqual(effectiveAgentConfig?.map(({ providerContract: _binding, ...entry }) => entry), [
    {
      role: 'A',
      name: 'Codex',
      provider: 'codex',
      cliPath: 'codex',
      model: 'gpt-5.6-sol',
      reasoningEffort: 'xhigh',
      serviceTier: 'fast',
      enabled: true,
      readOnly: false,
      source: 'global'
    },
    {
      role: 'B',
      name: 'Codex',
      provider: 'codex',
      cliPath: 'codex',
      model: 'gpt-5.6-terra',
      reasoningEffort: 'xhigh',
      serviceTier: 'default',
      enabled: true,
      readOnly: true,
      source: 'global'
    },
    {
      role: 'C',
      name: 'Codex',
      provider: 'codex',
      cliPath: 'codex',
      model: 'gpt-5.6-terra',
      reasoningEffort: 'xhigh',
      serviceTier: 'default',
      enabled: true,
      readOnly: true,
      source: 'global'
    }
  ])
  assert.match(
    String(executeRun?.configSnapshot?.globalSettingsSha256 || ''),
    /^[a-f0-9]{64}$/
  )
  assert.match(
    String(executeRun?.configSnapshot?.taskAgentConfigSha256 || ''),
    /^[a-f0-9]{64}$/
  )
  assert.equal(
    git(repository, 'status', '--porcelain').includes('feature.txt'),
    true
  )

  const acceptanceRequestId = `integration:accept:${taskId}`
  await options.beforeHumanAcceptance?.(taskId)
  const expectHumanAcceptance = options.expectHumanAcceptance !== false
  assert.equal(
    await sessionManager.acceptTask(taskId, {
      requestId: acceptanceRequestId,
      actorLabel: 'trusted-kernel-test'
    }),
    expectHumanAcceptance
  )
  const accepted = await sessionManager.getTask(taskId)
  if (!expectHumanAcceptance) {
    assert.equal(accepted?.status, 'awaiting_acceptance')
    const rejectedAudit = await listTaskAuditEvents(taskId)
    assert.equal(rejectedAudit.some(event => event.event_type === 'task.human_accepted'), false)
    return
  }
  assert.equal(accepted?.status, 'completed')
  assert.ok(
    accepted?.messages.some(
      (message) =>
        message.role === 'human' &&
        message.metadata?.action === 'human-acceptance' &&
        message.metadata.provenance === 'local-control'
    )
  )
  const audit = await listTaskAuditEvents(taskId)
  assert.ok(
    audit.some(
      (event) =>
        event.event_type === 'task.human_accepted' &&
        event.actor_type === 'human' &&
        event.request_id === acceptanceRequestId
    )
  )
}

function createProjectPathAlias(projectPath: string, suffix: string): string {
  if (process.platform === 'win32') return projectPath.replace(/\\/g, '/')
  const alias = `${projectPath}-${suffix}-alias`
  if (!existsSync(alias)) symlinkSync(projectPath, alias, 'dir')
  return alias
}

async function changeVerificationProfile(projectPath: string, suffix: string): Promise<void> {
  const stored = await saveVerificationProfile(
    createProjectPathAlias(projectPath, suffix),
    `Drifted ${suffix}`,
    [
      {
        name: `changed-${suffix}`,
        command: 'npm run changed-profile',
        required: true,
        timeout: 120000
      }
    ]
  )
  assert.equal(stored.projectPath, canonicalizeProjectLeasePath(projectPath))
}

class ProfileDriftBeforeCheckpointManager extends SessionManager {
  private drifted = false

  override async completeTaskRunForAcceptance(input: AcceptanceCheckpointInput): Promise<boolean> {
    if (!this.drifted) {
      this.drifted = true
      const task = await this.getTask(input.taskId)
      assert.ok(task?.projectPath)
      await changeVerificationProfile(task.projectPath, 'checkpoint')
    }
    return super.completeTaskRunForAcceptance(input)
  }
}

async function runCheckpointProfileDrift(repository: string, cliPath: string): Promise<void> {
  const driftManager = new ProfileDriftBeforeCheckpointManager()
  const { taskId, runId } = await createAuthorizedTask(repository, false, driftManager)
  const orchestrator = new AgentOrchestrator({ maxExecutionIterations: 1 }, driftManager)
  orchestrator.registerAgent(new CodexAdapter('A', cliPath, 'gpt-5.6-sol'))
  for (const role of ['B', 'C'] as const) {
    orchestrator.registerAgent(new CodexAdapter(role, cliPath, 'gpt-5.6-terra'))
  }

  orchestrator.reserveDevelopmentRun(taskId, repository)
  await orchestrator.runReservedDevelopmentLoop(taskId, undefined, runId)
  const task = await driftManager.getTask(taskId)
  assert.equal(task?.status, 'failed')
  assert.notEqual(task?.status, 'awaiting_acceptance')
  const run = (await driftManager.getTaskRuns(taskId)).find(candidate => candidate.id === runId)
  assert.equal(run?.status, 'failed')
  assert.ok(
    task?.messages.some(message =>
      message.content.includes('最终待验收原子门禁失败')
    )
  )
}

before(async () => {
  process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = artifactRoot
  const connection = requiredEnvironment()
  const admin = await mysql.createConnection(connection)
  try {
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``)
    await admin.query(
      `CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    )
  } finally {
    await admin.end()
  }
  initDb({
    ...connection,
    database,
    connectionLimit: 8,
    queueLimit: 32,
    acquireTimeoutMs: 5000
  })
  await runMigrations()
  manager = new SessionManager()
  process.env.AI_FACTORY_FAKE_CLI_LOG = fakeCliLog
})

after(async () => {
  await closeDb().catch(() => undefined)
  const admin = await mysql.createConnection(requiredEnvironment())
  try {
    await admin.query(`DROP DATABASE IF EXISTS \`${database}\``)
  } finally {
    await admin.end().catch(() => undefined)
    if (previousArtifactRoot === undefined)
      delete process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    else
      process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = previousArtifactRoot
    removeIntegrationFixtureSync(workRoot)
    delete process.env.AI_FACTORY_FAKE_CLI_LOG
  }
})

describe('trusted kernel MySQL + Git + fake Codex CLI', () => {
  it('keeps manual and direct-execution runs authorized, verified, reviewed, and awaiting acceptance', async () => {
    const cliPath = createFakeCodexCli()
    const legacyAliasRepository = createRepository('legacy-profile-alias')
    const legacyAlias = createProjectPathAlias(legacyAliasRepository, 'legacy')
    await execute(
      `INSERT INTO verification_profiles (project_path, name, commands)
       VALUES (?, 'Legacy alias', ?)`,
      [
        legacyAlias,
        JSON.stringify([
          { name: 'legacy-test', command: 'npm test', required: true, timeout: 120000 }
        ])
      ]
    )
    assert.ok((await reconcileVerificationProfilePaths()) >= 1)
    const reconciledProfile = await queryOne<{ project_path: string }>(
      'SELECT project_path FROM verification_profiles WHERE name = ?',
      ['Legacy alias']
    )
    assert.equal(
      reconciledProfile?.project_path,
      canonicalizeProjectLeasePath(legacyAliasRepository)
    )

    await runFlow(createRepository('manual-repository'), false, cliPath)
    await runFlow(createRepository('direct-repository'), true, cliPath)

    const calls = readFileSync(fakeCliLog, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { sandbox: string })
    assert.equal(
      calls.filter((call) => call.sandbox === 'workspace-write').length,
      2
    )
    assert.ok(calls.filter((call) => call.sandbox === 'read-only').length >= 6)

    await runCheckpointProfileDrift(createRepository('checkpoint-profile-drift'), cliPath)
    await runFlow(
      createRepository('human-acceptance-profile-drift'),
      false,
      cliPath,
      {
        beforeHumanAcceptance: async taskId => {
          const task = await manager.getTask(taskId)
          assert.ok(task?.projectPath)
          await changeVerificationProfile(task.projectPath, 'human-acceptance')
        },
        expectHumanAcceptance: false
      }
    )
  })

  it('persists observed post-execution risk denials before any reviewer invocation', async () => {
    const cliPath = createFakeCodexCli()
    for (const fixture of ['oversize', 'protected-path'] as const) {
      const repository = createRepository(`observed-risk-${fixture}`)
      const callsBefore = existsSync(fakeCliLog)
        ? readFileSync(fakeCliLog, 'utf8').trim().split(/\r?\n/).filter(Boolean).length
        : 0
      const { taskId, expectedStatus } = await createExecutionReadyTask(
        repository,
        true,
        fixture
      )
      const runId = await manager.admitTaskRun(taskId, 'execute', 'A', {
        transitionFrom: [expectedStatus],
        requestId: `integration:observed-risk:admit:${taskId}`
      })
      const orchestrator = new AgentOrchestrator({ maxExecutionIterations: 1 }, manager)
      orchestrator.registerAgent(new CodexAdapter('A', cliPath, 'gpt-5.6-sol'))
      for (const role of ['B', 'C'] as const) {
        orchestrator.registerAgent(new CodexAdapter(role, cliPath, 'gpt-5.6-terra'))
      }

      orchestrator.reserveDevelopmentRun(taskId, repository)
      await orchestrator.runReservedDevelopmentLoop(taskId, undefined, runId)

      const task = await manager.getTask(taskId)
      assert.equal(
        task?.status,
        'plan_ready',
        task?.messages
          .slice(-6)
          .map(message => `${message.role}: ${message.content}`)
          .join('\n')
      )
      assert.equal(task?.autoExecute, false)
      assert.equal(task?.codeReviews.length, 0)
      assert.equal((await manager.getTaskRuns(taskId)).find(run => run.id === runId)?.status, 'failed')
      const evidence = await queryOne<{
        stage: string
        policy_version: string | number
        policy_sha256: string
        input_sha256: string
        risk_level: string
        direct_execution_allowed: string | number | boolean
        reasons: string | string[]
        inputs: string | {
          riskContext: { expectedPaths: string[]; expectedChangedFiles: number; expectedChangedBytes: number }
        }
        request_id: string
      }>(
        `SELECT stage, policy_version, policy_sha256, input_sha256, risk_level,
                direct_execution_allowed, reasons, inputs, request_id
         FROM task_policy_decisions
         WHERE task_id = ? AND stage = 'post_execution' ORDER BY id DESC LIMIT 1`,
        [taskId]
      )
      assert.ok(evidence)
      assert.equal(evidence.stage, 'post_execution')
      assert.ok(Number(evidence.policy_version) >= 1)
      assert.match(evidence.policy_sha256, /^[a-f0-9]{64}$/)
      assert.match(evidence.input_sha256, /^[a-f0-9]{64}$/)
      assert.equal(evidence.risk_level, 'high')
      assert.equal(Boolean(Number(evidence.direct_execution_allowed)), false)
      assert.match(evidence.request_id, /observed-risk$/)
      const inputs = typeof evidence.inputs === 'string' ? JSON.parse(evidence.inputs) : evidence.inputs
      const reasons = typeof evidence.reasons === 'string' ? JSON.parse(evidence.reasons) : evidence.reasons
      if (fixture === 'oversize') {
        assert.deepEqual(inputs.riskContext.expectedPaths, ['feature.txt'])
        assert.equal(inputs.riskContext.expectedChangedFiles, 1)
        assert.ok(inputs.riskContext.expectedChangedBytes > 2 * 1024 * 1024)
        assert.ok(reasons.some((reason: string) => reason.includes('字节数超过')))
      } else {
        assert.deepEqual(inputs.riskContext.expectedPaths, ['backend/schema/observed.sql'])
        assert.equal(inputs.riskContext.expectedChangedFiles, 1)
        assert.ok(inputs.riskContext.expectedChangedBytes > 0)
        assert.ok(reasons.some((reason: string) => reason.includes('受保护区域')))
      }
      const callsAfter = readFileSync(fakeCliLog, 'utf8')
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(callsBefore)
        .map(line => JSON.parse(line) as { sandbox: string })
      assert.equal(callsAfter.filter(call => call.sandbox === 'workspace-write').length, 1)
      assert.equal(callsAfter.filter(call => call.sandbox === 'read-only').length, 0)
    }
  })

  it('atomically replaces a paused review checkpoint and rolls back every boundary on failure', async () => {
    const repository = createRepository('review-resume-repository')
    const { taskId, runId: pausedRunId } = await createAuthorizedTask(
      repository,
      false
    )
    assert.equal(
      await manager.pauseTaskRunForReview(taskId, pausedRunId, {
        iterations: 1,
        converged: false,
        paused: true,
        reason: 'integration-review'
      }),
      true
    )
    await manager.recordExecutionContinuationAuthorization(
      taskId,
      `integration:resume-auth:${taskId}`,
      'continue_execution',
      { previousStatus: 'reviewing' }
    )

    // The oversized audit request id fails after the old paused row would have been updated.
    // InnoDB must roll back that update, the replacement run, its lease and task status together.
    await assert.rejects(
      manager.admitTaskRun(taskId, 'execute', 'A', {
        transitionFrom: ['reviewing'],
        pausedRunId,
        requestId: 'x'.repeat(200)
      })
    )
    let task = await manager.getTask(taskId)
    let runs = await manager.getTaskRuns(taskId)
    assert.equal(task?.status, 'reviewing')
    assert.equal(runs.find((run) => run.id === pausedRunId)?.status, 'paused')
    assert.equal(runs.filter((run) => run.status === 'running').length, 0)

    const replacementRunId = await manager.admitTaskRun(
      taskId,
      'execute',
      'A',
      {
        transitionFrom: ['reviewing'],
        pausedRunId,
        requestId: `integration:resume:${taskId}`
      }
    )
    task = await manager.getTask(taskId)
    runs = await manager.getTaskRuns(taskId)
    assert.equal(task?.status, 'executing')
    assert.equal(
      runs.find((run) => run.id === pausedRunId)?.status,
      'completed'
    )
    assert.equal(
      runs.find((run) => run.id === replacementRunId)?.status,
      'running'
    )
    assert.equal(runs.filter((run) => run.status === 'paused').length, 0)
    assert.equal(runs.filter((run) => run.status === 'running').length, 1)

    assert.equal(
      await manager.cancelTaskRunBoundary(taskId, replacementRunId),
      true
    )
  })

  it('rejects execute admission while commit or rollback owns the project operation lock', async () => {
    for (const operation of ['commit', 'rollback'] as const) {
      const repository = createRepository(`${operation}-boundary-repository`)
      const { taskId, expectedStatus } = await createExecutionReadyTask(
        repository,
        false
      )
      const boundaryOwner = new SessionManager()
      const admissionOwner = new SessionManager()
      const entered = deferred()
      const release = deferred()
      let boundaryCompleted = false

      const boundary = boundaryOwner.withProjectOperationBoundary(
        taskId,
        {
          operation,
          requestId: `integration:${operation}-boundary:${taskId}`,
          actorLabel: 'trusted-kernel-test'
        },
        async () => {
          entered.resolve()
          await release.promise
          boundaryCompleted = true
          return operation
        }
      )

      await entered.promise
      let agentStarts = 0
      try {
        await assert.rejects(async () => {
          await admissionOwner.admitTaskRun(taskId, 'execute', 'A', {
            transitionFrom: [expectedStatus],
            requestId: `integration:${operation}-blocked-admit:${taskId}`
          })
          // The route starts the Agent only after admission returns. Reaching this line would
          // therefore demonstrate that the project boundary did not stop execution in time.
          agentStarts++
        }, /Could not acquire database lock/)
        assert.equal(agentStarts, 0)
        assert.equal(boundaryCompleted, false)
        assert.equal((await manager.getTask(taskId))?.status, expectedStatus)
        assert.equal((await manager.getTaskRuns(taskId)).length, 0)
      } finally {
        release.resolve()
      }

      assert.equal(await boundary, operation)
      assert.equal(boundaryCompleted, true)

      const runId = await admissionOwner.admitTaskRun(taskId, 'execute', 'A', {
        transitionFrom: [expectedStatus],
        requestId: `integration:${operation}-released-admit:${taskId}`
      })
      agentStarts++
      assert.equal(agentStarts, 1)
      assert.equal((await manager.getTask(taskId))?.status, 'executing')
      assert.equal(
        (await manager.getTaskRuns(taskId)).filter(
          (run) => run.status === 'running'
        ).length,
        1
      )
      assert.equal(
        await admissionOwner.cancelTaskRunBoundary(taskId, runId),
        true
      )
    }
  })

  it('serializes delete against execute admission without leaving a deleted active writer', async () => {
    let deleteWins = 0
    let admissionWins = 0

    for (let iteration = 0; iteration < 6; iteration++) {
      const repository = createRepository(`delete-admission-race-${iteration}`)
      const { taskId, expectedStatus } = await createExecutionReadyTask(
        repository,
        false
      )
      const deleteOwner = new SessionManager()
      const admissionOwner = new SessionManager()
      const start = deferred()
      let admittedRunId: string | undefined
      let agentStarts = 0

      const launchDelete = () =>
        (async () => {
          await start.promise
          return deleteOwner.deleteTask(taskId)
        })()
      const launchAdmission = () =>
        (async () => {
          await start.promise
          admittedRunId = await admissionOwner.admitTaskRun(
            taskId,
            'execute',
            'A',
            {
              transitionFrom: [expectedStatus],
              requestId: `integration:delete-admission-race:${taskId}`
            }
          )
          // Mirrors the route boundary: an Agent may only start after durable admission succeeds.
          agentStarts++
          return admittedRunId
        })()

      let deletePromise: Promise<'deleted' | 'not_found' | 'active'>
      let admissionPromise: Promise<string>
      if (iteration % 2 === 0) {
        deletePromise = launchDelete()
        admissionPromise = launchAdmission()
      } else {
        admissionPromise = launchAdmission()
        deletePromise = launchDelete()
      }
      start.resolve()

      const [deleteResult, admissionResult] = await Promise.allSettled([
        deletePromise,
        admissionPromise
      ])
      assert.equal(deleteResult.status, 'fulfilled')

      const canonicalProject = canonicalizeProjectLeasePath(repository)
      const state = await queryOne<{
        task_count: string | number
        run_count: string | number
        active_run_count: string | number
        active_lease_count: string | number
      }>(
        `SELECT
           (SELECT COUNT(*) FROM tasks WHERE id = ?) AS task_count,
           (SELECT COUNT(*) FROM task_runs WHERE task_id = ?) AS run_count,
           (SELECT COUNT(*) FROM task_runs WHERE task_id = ? AND status = 'running') AS active_run_count,
           (SELECT COUNT(*) FROM control_plane_leases
             WHERE canonical_resource IN (?, ?)
               AND holder_id IS NOT NULL AND expires_at > UTC_TIMESTAMP(3)) AS active_lease_count`,
        [
          taskId,
          taskId,
          taskId,
          `task:${taskId}`,
          `project:${canonicalProject}`
        ]
      )
      assert.ok(state)

      try {
        if (Number(state.task_count) === 0) {
          deleteWins++
          assert.equal(
            deleteResult.status === 'fulfilled' && deleteResult.value,
            'deleted'
          )
          assert.equal(admissionResult.status, 'rejected')
          assert.equal(agentStarts, 0)
          assert.equal(Number(state.run_count), 0)
          assert.equal(Number(state.active_run_count), 0)
          assert.equal(Number(state.active_lease_count), 0)
        } else {
          admissionWins++
          assert.equal(admissionResult.status, 'fulfilled')
          assert.equal(
            deleteResult.status === 'fulfilled' && deleteResult.value,
            'active'
          )
          assert.equal(agentStarts, 1)
          assert.equal((await manager.getTask(taskId))?.status, 'executing')
          assert.equal(Number(state.run_count), 1)
          assert.equal(Number(state.active_run_count), 1)
          assert.equal(Number(state.active_lease_count), 2)
        }
      } finally {
        if (admittedRunId) {
          assert.equal(
            await admissionOwner.cancelTaskRunBoundary(taskId, admittedRunId),
            true
          )
        }
      }
    }

    assert.equal(deleteWins + admissionWins, 6)
  })
})
