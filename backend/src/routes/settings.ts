import { Router, Response } from 'express'
import fs from 'fs'
import path from 'path'
import { execute, query, queryOne } from '../db.js'
import { getProjects } from '../services/config-service.js'
import { PATHS } from '../utils/paths.js'
import { success, error } from '../utils/result.js'
import { getErrorMessage, getErrorStatus } from '../utils/http.js'
import { orchestrator } from '../services/session/agent-orchestrator.js'
import { createAdapter } from '../services/agent/provider-registry.js'
import {
  getContentLimitsSnapshot,
  getContentLimitValidationError,
  saveContentLimits,
} from '../services/content-limit-service.js'

export const settingsRouter = Router()

// Agent 配置
export interface AgentConfigEntry {
  role: 'A' | 'B' | 'C'
  name: string
  provider: 'claude-code' | 'codex' | 'codewhale'
  cliPath: string
  model?: string
  enabled: boolean
}

const defaultAgentConfig: AgentConfigEntry[] = [
  { role: 'A', name: 'Claude Code', provider: 'claude-code', cliPath: 'claude', enabled: true },
  {
    role: 'B',
    name: 'Codex',
    provider: 'codex',
    cliPath: 'codex',
    model: 'gpt-5.5',
    enabled: true,
  },
  {
    role: 'C',
    name: 'CodeWhale',
    provider: 'codewhale',
    cliPath: 'codewhale',
    model: 'deepseek-v4-pro',
    enabled: true,
  },
]

let currentAgentConfig: AgentConfigEntry[] = [...defaultAgentConfig]

function isConfigObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function getAgentConfigValidationError(value: unknown): string | null {
  if (!Array.isArray(value)) return 'Invalid configuration format'
  if (value.length !== 3) return 'Agent configuration must contain A, B, and C exactly once'

  const validRoles = ['A', 'B', 'C'] as const
  const validProviders = ['claude-code', 'codex', 'codewhale'] as const
  const seenRoles = new Set<string>()
  for (const entry of value) {
    if (!isConfigObject(entry)) return 'Each agent configuration must be an object'
    if (!validRoles.includes(entry.role as (typeof validRoles)[number])) {
      return `Invalid role: ${String(entry.role)}`
    }
    if (seenRoles.has(String(entry.role))) return `Duplicate role: ${String(entry.role)}`
    seenRoles.add(String(entry.role))
    if (!validProviders.includes(entry.provider as (typeof validProviders)[number])) {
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
  const rows = await query<Record<string, unknown>>(
    "SELECT value FROM settings WHERE `key` = 'agent_config'"
  )
  if (rows.length > 0 && rows[0].value) {
    const config = typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value
    if (!Array.isArray(config)) throw new Error('Stored agent_config must be an array')
    if (config.length > 0) {
      const validationError = getAgentConfigValidationError(config)
      if (validationError) throw new Error(`Stored agent_config is invalid: ${validationError}`)
      currentAgentConfig = (config as AgentConfigEntry[]).map(entry => ({ ...entry }))
      console.log('[Settings] Loaded agent config from database')
      return currentAgentConfig
    }
  }
  currentAgentConfig = [...defaultAgentConfig]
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
      message: ok ? undefined : `Expected ${expected}`,
    }
  } catch (err) {
    return {
      key,
      label,
      ok: false,
      value: targetPath,
      message: err instanceof Error ? err.message : String(err),
    }
  }
}

function envCheck(name: string): CheckResult {
  const hasValue = Boolean(process.env[name])
  return {
    key: name,
    label: name,
    ok: hasValue,
    value: hasValue ? 'set' : 'missing',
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
      pathCheck('logsDir', 'Logs directory', PATHS.logsDir, 'directory'),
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
      message: databaseMessage,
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
      message: projectsMessage,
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
        ok: checks.every(c => c.ok),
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
      registered: orchestrator.getAgent(config.role) !== undefined,
    }))
    res.json(success(agents))
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})

// 更新 Agent 配置
settingsRouter.put('/agents', async (req, res: Response) => {
  try {
    const configs = req.body as AgentConfigEntry[]

    const validationError = getAgentConfigValidationError(configs)
    if (validationError) {
      res.status(400).json(error(validationError))
      return
    }

    if (orchestrator.hasActiveRuns()) {
      res.status(409).json(error('Agent configuration cannot change while a task is active'))
      return
    }

    const preparedAdapters = configs
      .filter(config => config.enabled)
      .map(config => {
        const adapter = createAdapter(
          config.provider,
          config.role as 'A' | 'B' | 'C',
          config.cliPath,
          config.model
        )
        if (!adapter) throw new Error(`Provider is not registered: ${config.provider}`)
        return { config, adapter }
      })

    // 先持久化；失败时不得让内存配置伪装成保存成功。
    await execute(
      'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
      ['agent_config', JSON.stringify(configs), JSON.stringify(configs)]
    )

    // 先注销所有现有的 Agent
    for (const role of orchestrator.getRegisteredAgents()) {
      await orchestrator.unregisterAgent(role)
    }

    currentAgentConfig = configs.map(config => ({ ...config }))

    // 重新注册启用的 Agent 适配器
    for (const { config, adapter } of preparedAdapters) {
      orchestrator.registerAgent(adapter)
      console.log(
        `[Settings] Registered agent ${config.role} (${config.name}) with ${config.provider}`
      )
    }

    res.json(success(currentAgentConfig))
  } catch (err) {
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
    if (orchestrator.hasActiveRuns()) {
      res.status(409).json(error('Content limits cannot change while a task is active'))
      return
    }
    res.json(success(await saveContentLimits(req.body)))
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
            error,
          }
        })
    )

    const summary = {
      total: healthResults.length,
      available: healthResults.filter(h => h.available).length,
      unavailable: healthResults.filter(h => !h.available).length,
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

    const result = await agent.execute(
      '这是连接健康检查。不要读取或修改文件，不要调用工具，只回复 OK。',
      {
        timeout: 60000,
        workingDirectory: process.cwd(),
        readOnly: true,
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
        usage: result.usage,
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
        tasksWithTokenUsage: tokenRow ? Number(tokenRow.cnt) : 0,
      })
    )
  } catch (err) {
    res.status(getErrorStatus(err)).json(error(getErrorMessage(err)))
  }
})
