import { Router, Response } from 'express'
import fs from 'fs'
import path from 'path'
import { query, queryOne, withTransaction } from '../db.js'
import { getProjects } from '../services/config-service.js'
import { PATHS } from '../utils/paths.js'
import { success, error } from '../utils/result.js'
import { getErrorMessage, getErrorStatus } from '../utils/http.js'
import { orchestrator } from '../services/session/agent-orchestrator.js'
import { sessionManager } from '../services/session/session-manager.js'
import {
  createAdapter,
  getProviderCandidateAssessments,
  getProviderSelectionContractError,
  getRegisteredProviderManifests
} from '../services/agent/provider-registry.js'
import { PROVIDER_MANIFEST_SCHEMA_VERSION } from '../services/agent/provider-contract.js'
import {
  getContentLimitsSnapshot,
  getContentLimitValidationError,
  saveContentLimits
} from '../services/content-limit-service.js'
import {
  getIterationConfigSnapshot,
  getIterationConfigValidationError,
  saveIterationConfig
} from '../services/iteration-config-service.js'
import {
  agentConcurrencyGovernor,
  getGlobalProcessResourceSnapshot,
  getRuntimeResourceLimits,
  hasAgentInvocationCapacity
} from '../services/resource-governor.js'
import { getDefaultTaskResourceBudget } from '../services/task-resource-budget-service.js'
import { getPersistentAgentQueueMetrics } from '../services/agent-invocation-service.js'
import { writeStructuredLog } from '../services/observability/structured-logger.js'

export const settingsRouter = Router()

/** Read-only admission/budget snapshot shown before a task is started. */
settingsRouter.get('/resources', async (_req, res: Response) => {
  try {
    const limits = getRuntimeResourceLimits()
    const persistentQueue = await getPersistentAgentQueueMetrics()
    res.json(
      success({
        taskBudgetDefaults: getDefaultTaskResourceBudget(),
        concurrency: agentConcurrencyGovernor.snapshot(),
        processes: getGlobalProcessResourceSnapshot(),
        persistentQueue,
        invocationOutputBytes: limits.agentOutputBytes,
        costBasis: 'estimated_from_provider_reported_tokens'
      })
    )
  } catch (err: unknown) {
    res.status(500).json(error(getErrorMessage(err)))
  }
})

// Agent 配置
export interface AgentConfigEntry {
  role: 'A' | 'B' | 'C'
  name: string
  /** Provider id must be present in the compiled registry and satisfy this role's contract. */
  provider: string
  cliPath: string
  model?: string
  reasoningEffort?: string
  serviceTier?: string
  enabled: boolean
}

const VALID_REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra'
] as const
const VALID_SERVICE_TIERS = ['default', 'priority', 'flex', 'fast'] as const
export const AGENT_DEFAULTS_MIGRATION_KEY = 'agent_defaults_version'
export const AGENT_DEFAULTS_VERSION = 3

export const DEFAULT_AGENT_CONFIG: AgentConfigEntry[] = [
  {
    role: 'A',
    name: 'Codex',
    provider: 'codex',
    cliPath: 'codex',
    model: 'gpt-5.6-sol',
    reasoningEffort: 'xhigh',
    serviceTier: 'fast',
    enabled: true
  },
  {
    role: 'B',
    name: 'Codex',
    provider: 'codex',
    cliPath: 'codex',
    model: 'gpt-5.6-terra',
    reasoningEffort: 'xhigh',
    serviceTier: 'default',
    enabled: true
  },
  {
    role: 'C',
    name: 'Codex',
    provider: 'codex',
    cliPath: 'codex',
    model: 'gpt-5.6-terra',
    reasoningEffort: 'xhigh',
    serviceTier: 'default',
    enabled: true
  }
]

let currentAgentConfig: AgentConfigEntry[] = DEFAULT_AGENT_CONFIG.map(entry => ({ ...entry }))

export function isAgentDefaultsMigrationApplied(value: unknown): boolean {
  if (value === null || value === undefined) return false
  try {
    const parsed = typeof value === 'string' ? (JSON.parse(value) as unknown) : value
    return typeof parsed === 'number' && parsed >= AGENT_DEFAULTS_VERSION
  } catch {
    return false
  }
}

/**
 * Fill newly added optional defaults without replacing custom provider/model choices.
 * The legacy-model migration is load-only so a later explicit PUT can still select an old model.
 */
export function normalizeAgentConfig(
  config: AgentConfigEntry[],
  upgradeLegacyDefaults = false
): AgentConfigEntry[] {
  return config.map(entry => {
    const roleDefault = DEFAULT_AGENT_CONFIG.find(candidate => candidate.role === entry.role)
    if (!roleDefault) return { ...entry }
    let normalized = { ...entry }

    if (upgradeLegacyDefaults && isLegacyBuiltInDefault(entry)) {
      const legacyNames: Record<AgentConfigEntry['role'], string[]> = {
        A: ['Claude', 'Claude Code'],
        B: ['Codex'],
        C: ['Whale', 'CodeWhale']
      }
      normalized = {
        ...entry,
        name: legacyNames[entry.role].includes(entry.name) ? roleDefault.name : entry.name,
        provider: roleDefault.provider,
        cliPath: roleDefault.cliPath,
        model: roleDefault.model,
        reasoningEffort: roleDefault.reasoningEffort,
        serviceTier: roleDefault.serviceTier
      }
    }

    // A/B/C are roles rather than fixed harnesses. When a role uses Codex, fill only omitted
    // runtime fields from that role's default; explicit provider/model choices remain untouched.
    if (normalized.provider === 'codex') {
      if (normalized.model === undefined) normalized.model = roleDefault.model
      if (normalized.reasoningEffort === undefined) {
        normalized.reasoningEffort = roleDefault.reasoningEffort
      }
      if (normalized.serviceTier === undefined) normalized.serviceTier = roleDefault.serviceTier
    }
    return normalized
  })
}

function isLegacyBuiltInDefault(entry: AgentConfigEntry): boolean {
  if (entry.role === 'A') {
    return (
      entry.provider === 'claude-code' &&
      entry.cliPath === 'claude' &&
      entry.model === undefined &&
      entry.reasoningEffort === undefined &&
      entry.serviceTier === undefined
    )
  }

  if (entry.role === 'B') {
    if (entry.provider !== 'codex' || entry.cliPath !== 'codex') return false
    const legacyModel =
      entry.model === undefined || entry.model === 'gpt-5.5' || entry.model === 'gpt-5.6-sol'
    const legacyEffort = entry.reasoningEffort === undefined || entry.reasoningEffort === 'medium'
    const legacyTier = entry.serviceTier === undefined || entry.serviceTier === 'default'
    return legacyModel && legacyEffort && legacyTier
  }

  return (
    entry.provider === 'codewhale' &&
    entry.cliPath === 'codewhale' &&
    (entry.model === undefined ||
      entry.model === 'deepseek-v4-pro' ||
      entry.model === 'deepseek-v4-flash') &&
    entry.reasoningEffort === undefined &&
    entry.serviceTier === undefined
  )
}

function isConfigObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function getAgentConfigValidationError(value: unknown): string | null {
  if (!Array.isArray(value)) return 'Invalid configuration format'
  if (value.length !== 3) return 'Agent configuration must contain A, B, and C exactly once'

  const validRoles = ['A', 'B', 'C'] as const
  const seenRoles = new Set<string>()
  for (const entry of value) {
    if (!isConfigObject(entry)) return 'Each agent configuration must be an object'
    if (!validRoles.includes(entry.role as (typeof validRoles)[number])) {
      return `Invalid role: ${String(entry.role)}`
    }
    if (seenRoles.has(String(entry.role))) return `Duplicate role: ${String(entry.role)}`
    seenRoles.add(String(entry.role))
    if (typeof entry.provider !== 'string' || !entry.provider.trim()) {
      return `Invalid provider: ${String(entry.provider)}`
    }
    if (typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 255) {
      return `Agent ${String(entry.role)} must have a name of at most 255 characters`
    }
    if (typeof entry.cliPath !== 'string' || !entry.cliPath.trim() || entry.cliPath.length > 500) {
      return `Agent ${String(entry.role)} must have a cliPath of at most 500 characters`
    }
    if (
      entry.model !== undefined &&
      (typeof entry.model !== 'string' || entry.model.length > 255)
    ) {
      return `Agent ${String(entry.role)} model must be a string of at most 255 characters`
    }
    if (
      entry.reasoningEffort !== undefined &&
      !VALID_REASONING_EFFORTS.includes(
        entry.reasoningEffort as (typeof VALID_REASONING_EFFORTS)[number]
      )
    ) {
      return `Agent ${String(entry.role)} has an invalid reasoningEffort`
    }
    if (
      entry.serviceTier !== undefined &&
      !VALID_SERVICE_TIERS.includes(entry.serviceTier as (typeof VALID_SERVICE_TIERS)[number])
    ) {
      return `Agent ${String(entry.role)} has an invalid serviceTier`
    }
    const providerContractError = getProviderSelectionContractError({
      providerId: entry.provider,
      role: entry.role as 'A' | 'B' | 'C',
      model: typeof entry.model === 'string' ? entry.model : undefined,
      reasoningEffort:
        typeof entry.reasoningEffort === 'string' ? entry.reasoningEffort : undefined,
      serviceTier: typeof entry.serviceTier === 'string' ? entry.serviceTier : undefined
    })
    if (providerContractError) {
      return `Invalid provider: ${entry.provider}. ${providerContractError}`
    }
    if (typeof entry.enabled !== 'boolean') {
      return `Agent ${String(entry.role)} enabled must be boolean`
    }
  }

  const entries = value as AgentConfigEntry[]
  if (entries.find(entry => entry.role === 'A')?.enabled !== true) {
    return 'Agent A must remain enabled'
  }
  if (!entries.some(entry => (entry.role === 'B' || entry.role === 'C') && entry.enabled)) {
    return 'At least one reviewer (B or C) must remain enabled'
  }
  return null
}

export function isExpectedAgentProbeResponse(content: string): boolean {
  return content.trim().toUpperCase() === 'OK'
}

/**
 * 从数据库加载 Agent 配置
 */
export async function loadAgentConfig(): Promise<AgentConfigEntry[]> {
  const migrationRow = await queryOne<{ value: unknown }>(
    'SELECT value FROM settings WHERE `key` = ?',
    [AGENT_DEFAULTS_MIGRATION_KEY]
  )
  const upgradeLegacyDefaults = !isAgentDefaultsMigrationApplied(migrationRow?.value)
  const rows = await query<Record<string, unknown>>(
    "SELECT value FROM settings WHERE `key` = 'agent_config'"
  )
  if (rows.length > 0 && rows[0].value) {
    const config = typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value
    if (!Array.isArray(config)) throw new Error('Stored agent_config must be an array')
    if (config.length > 0) {
      const validationError = getAgentConfigValidationError(config)
      if (validationError) throw new Error(`Stored agent_config is invalid: ${validationError}`)
      const normalizedConfig = normalizeAgentConfig(
        config as AgentConfigEntry[],
        upgradeLegacyDefaults
      )
      const configChanged = JSON.stringify(normalizedConfig) !== JSON.stringify(config)
      if (configChanged || upgradeLegacyDefaults) {
        const serialized = JSON.stringify(normalizedConfig)
        // Persist config and the one-time marker atomically before publishing to memory.
        await withTransaction(async db => {
          if (configChanged) {
            await db.execute(
              'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
              ['agent_config', serialized, serialized]
            )
          }
          const version = JSON.stringify(AGENT_DEFAULTS_VERSION)
          await db.execute(
            'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
            [AGENT_DEFAULTS_MIGRATION_KEY, version, version]
          )
        })
        if (configChanged) console.log('[Settings] Upgraded legacy agent defaults in database')
      }
      currentAgentConfig = normalizedConfig
      console.log('[Settings] Loaded agent config from database')
      return currentAgentConfig
    }
  }
  const defaults = DEFAULT_AGENT_CONFIG.map(entry => ({ ...entry }))
  const serialized = JSON.stringify(defaults)
  const version = JSON.stringify(AGENT_DEFAULTS_VERSION)
  await withTransaction(async db => {
    await db.execute(
      'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
      ['agent_config', serialized, serialized]
    )
    await db.execute(
      'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
      [AGENT_DEFAULTS_MIGRATION_KEY, version, version]
    )
  })
  currentAgentConfig = defaults
  return currentAgentConfig
}

interface CheckResult {
  key: string
  label: string
  ok: boolean
  value?: string | number | boolean
  message?: string
}

function pathCheck(
  key: string,
  label: string,
  targetPath: string,
  expected: 'file' | 'directory'
): CheckResult {
  try {
    const stat = fs.statSync(targetPath)
    const ok = expected === 'file' ? stat.isFile() : stat.isDirectory()
    return {
      key,
      label,
      ok,
      value: targetPath,
      message: ok ? undefined : `Expected ${expected}`
    }
  } catch (err) {
    return {
      key,
      label,
      ok: false,
      value: targetPath,
      message: err instanceof Error ? err.message : String(err)
    }
  }
}

function envCheck(name: string): CheckResult {
  const hasValue = Boolean(process.env[name])
  return {
    key: name,
    label: name,
    ok: hasValue,
    value: hasValue ? 'set' : 'missing'
  }
}

settingsRouter.get('/status', async (_req, res: Response) => {
  try {
    const cwd = path.resolve(process.cwd())
    const managerRoot =
      path.basename(cwd).toLowerCase() === 'backend' ? path.resolve(cwd, '..') : cwd
    const host = process.env.AI_FACTORY_MANAGER_HOST || 'localhost'
    const port = Number(process.env.AI_FACTORY_MANAGER_PORT || 3001)
    const backendUrl = `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`
    const checks: CheckResult[] = [
      envCheck('AI_FACTORY_MYSQL_HOST'),
      envCheck('AI_FACTORY_MYSQL_PORT'),
      envCheck('AI_FACTORY_MYSQL_DATABASE'),
      envCheck('AI_FACTORY_MYSQL_USER'),
      envCheck('AI_FACTORY_MYSQL_PASSWORD'),
      pathCheck('managerRoot', 'Manager repository', managerRoot, 'directory'),
      pathCheck('aiFactoryRoot', 'AI-Factory root', PATHS.aiFactoryRoot, 'directory'),
      pathCheck('projectsConfig', 'Projects config', PATHS.projectsConfig, 'file'),
      pathCheck('logsDir', 'Logs directory', PATHS.logsDir, 'directory')
    ]

    let databaseOk = false
    let databaseMessage: string | undefined
    try {
      databaseOk = Boolean(await queryOne<{ ok: number }>('SELECT 1 AS ok'))
    } catch (err) {
      databaseMessage = err instanceof Error ? err.message : String(err)
    }

    checks.push({
      key: 'database',
      label: 'MySQL connection',
      ok: databaseOk,
      value: databaseOk,
      message: databaseMessage
    })

    let projects: ReturnType<typeof getProjects> = []
    let projectsMessage: string | undefined
    try {
      projects = getProjects()
    } catch (err) {
      projectsMessage = err instanceof Error ? err.message : String(err)
    }

    checks.push({
      key: 'projects',
      label: 'Configured projects',
      ok: projects.length > 0,
      value: projects.length,
      message: projectsMessage
    })

    res.json(
      success({
        managerRoot,
        aiFactoryRoot: PATHS.aiFactoryRoot,
        host,
        port,
        backendUrl,
        projects,
        checks,
        ok: checks.every(c => c.ok)
      })
    )
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

// 获取 Agent 配置
settingsRouter.get('/agents', (_req, res: Response) => {
  try {
    const agents = currentAgentConfig.map(config => ({
      ...config,
      // 检查 Agent 是否可用（简化版，不实际调用 CLI）
      registered: orchestrator.getAgent(config.role) !== undefined
    }))
    res.json(success(agents))
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

// Compiled registry inventory only. Candidate assessments have no factory and cannot be selected.
settingsRouter.get('/providers', (_req, res: Response) => {
  res.json(
    success({
      schemaVersion: PROVIDER_MANIFEST_SCHEMA_VERSION,
      providers: getRegisteredProviderManifests(),
      candidates: getProviderCandidateAssessments()
    })
  )
})

// 更新 Agent 配置
settingsRouter.put('/agents', async (req, res: Response) => {
  try {
    const requestedConfigs = req.body as AgentConfigEntry[]

    const validationError = getAgentConfigValidationError(requestedConfigs)
    if (validationError) {
      res.status(400).json(error(validationError))
      return
    }

    const releaseConfigurationLease = orchestrator.tryAcquireGlobalConfigurationUpdate()
    if (!releaseConfigurationLease) {
      res.status(409).json(error('Agent configuration cannot change while a task is active'))
      return
    }

    try {
      const configs = normalizeAgentConfig(requestedConfigs)

      const preparedAdapters = configs
        .filter(config => config.enabled)
        .map(config => {
          const adapter = createAdapter(
            config.provider,
            config.role as 'A' | 'B' | 'C',
            config.cliPath,
            config.model,
            {
              reasoningEffort: config.reasoningEffort,
              serviceTier: config.serviceTier
            }
          )
          if (!adapter) throw new Error(`Provider is not registered: ${config.provider}`)
          return { config, adapter }
        })

      // 先持久化；失败时不得让内存配置伪装成保存成功。
      const persisted = await sessionManager.updateGlobalAgentConfigIfIdle(configs)
      if (!persisted) {
        res.status(409).json(error('Agent configuration cannot change while a durable run is active'))
        return
      }

      // 配置 lease 会阻止新 run；完整替换期间不会出现旧 A 搭配新 reviewer。
      for (const role of orchestrator.getRegisteredAgents()) {
        await orchestrator.unregisterAgent(role)
      }

      currentAgentConfig = configs.map(config => ({ ...config }))

      for (const { config, adapter } of preparedAdapters) {
        orchestrator.registerAgent(adapter)
        writeStructuredLog({
          eventType: 'settings.agent_registered',
          provider: config.provider,
          model: config.model,
          attributes: { role: config.role }
        })
      }

      res.json(success(currentAgentConfig))
    } finally {
      releaseConfigurationLease()
    }
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

// 获取全局方案与执行循环的基础最大轮数。
settingsRouter.get('/iterations', (_req, res: Response) => {
  res.json(success(getIterationConfigSnapshot()))
})

// 使用完整快照更新轮数；运行中的循环已捕获旧快照，因此禁止活跃运行期间修改。
settingsRouter.put('/iterations', async (req, res: Response) => {
  try {
    const validationError = getIterationConfigValidationError(req.body)
    if (validationError) {
      res.status(400).json(error(validationError))
      return
    }
    const releaseConfigurationLease = orchestrator.tryAcquireGlobalConfigurationUpdate()
    if (!releaseConfigurationLease) {
      res.status(409).json(error('Iteration configuration cannot change while a task is active'))
      return
    }

    try {
      const config = await saveIterationConfig(req.body)
      orchestrator.setIterationConfig(config)
      res.json(success(config))
    } finally {
      releaseConfigurationLease()
    }
  } catch (err: unknown) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

// 获取所有任务字段和 Agent I/O 字符上限。
settingsRouter.get('/content-limits', (_req, res: Response) => {
  res.json(success(getContentLimitsSnapshot()))
})

// 更新限制时使用完整快照，避免部分更新意外重置其他角色。
settingsRouter.put('/content-limits', async (req, res: Response) => {
  try {
    const validationError = getContentLimitValidationError(req.body)
    if (validationError) {
      res.status(400).json(error(validationError))
      return
    }
    const releaseConfigurationLease = orchestrator.tryAcquireGlobalConfigurationUpdate()
    if (!releaseConfigurationLease) {
      res.status(409).json(error('Content limits cannot change while a task is active'))
      return
    }
    try {
      res.json(success(await saveContentLimits(req.body)))
    } finally {
      releaseConfigurationLease()
    }
  } catch (err: unknown) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

// Agent 健康检查（实际调用 CLI 验证可用性）
settingsRouter.get('/agents/health', async (_req, res: Response) => {
  try {
    const healthResults = await Promise.all(
      currentAgentConfig
        .filter(c => c.enabled)
        .map(async config => {
          const startTime = Date.now()
          let available = false
          let error: string | undefined

          try {
            const agent = orchestrator.getAgent(config.role)
            if (agent && typeof agent.isAvailable === 'function') {
              available = await agent.isAvailable()
            }
          } catch (err) {
            error = err instanceof Error ? err.message : String(err)
          }

          const responseTime = Date.now() - startTime

          return {
            role: config.role,
            name: config.name,
            provider: config.provider,
            model: config.model,
            cliPath: config.cliPath,
            enabled: config.enabled,
            available,
            responseTime,
            registered: orchestrator.getAgent(config.role) !== undefined,
            error
          }
        })
    )

    const summary = {
      total: healthResults.length,
      available: healthResults.filter(h => h.available).length,
      unavailable: healthResults.filter(h => !h.available).length
    }

    res.json(success({ summary, agents: healthResults }))
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

// 显式深度探测：实际完成一次只读推理，用于验证认证、provider 和 model。
// 不放进自动健康检查，避免页面刷新产生费用。
settingsRouter.post('/agents/:role/probe', async (req, res: Response) => {
  try {
    const role = req.params.role
    if (!['A', 'B', 'C'].includes(role)) {
      res.status(400).json(error('Invalid agent role'))
      return
    }
    if (orchestrator.hasActiveRuns()) {
      res.status(409).json(error('Cannot probe an agent while a task is active'))
      return
    }
    const agent = orchestrator.getAgent(role)
    if (!agent) {
      res.status(404).json(error(`Agent ${role} is not registered`))
      return
    }
    if (!hasAgentInvocationCapacity(role as 'A' | 'B' | 'C')) {
      res.status(429).json(error(`Agent ${role} capacity is currently exhausted; retry later`))
      return
    }

    const result = await agent.execute(
      '这是连接健康检查。不要读取或修改文件，不要调用工具，只回复 OK。',
      {
        timeout: 60000,
        workingDirectory: process.cwd(),
        readOnly: true
      }
    )
    if (!result.success) {
      res.status(502).json(error(result.error || 'Agent inference probe failed'))
      return
    }
    if (!isExpectedAgentProbeResponse(result.content)) {
      res.status(502).json(error('Agent inference probe returned an unexpected response'))
      return
    }
    res.json(
      success({
        role,
        provider: agent.provider,
        model: agent.model,
        response: result.content.trim(),
        duration: result.duration,
        usage: result.usage
      })
    )
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

// 系统仪表板统计（任务分布、Token 用量、活跃度）
settingsRouter.get('/stats', async (_req, res: Response) => {
  try {
    const statusRows = await query<{ status: string; count: number }>(
      'SELECT status, COUNT(*) as count FROM tasks GROUP BY status'
    )
    const byStatus: Record<string, number> = {}
    let total = 0
    for (const r of statusRows) {
      byStatus[r.status] = Number(r.count)
      total += Number(r.count)
    }
    const activeRow = await queryOne<{ cnt: number }>(
      'SELECT COUNT(*) as cnt FROM tasks WHERE updated_at > DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR)'
    )
    const tokenRow = await queryOne<{ cnt: number }>(
      'SELECT COUNT(*) as cnt FROM tasks WHERE token_usage IS NOT NULL AND JSON_LENGTH(token_usage) > 0'
    )
    res.json(
      success({
        total,
        active24h: activeRow ? Number(activeRow.cnt) : 0,
        byStatus,
        tasksWithTokenUsage: tokenRow ? Number(tokenRow.cnt) : 0
      })
    )
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})
