import express, { Request, Response, NextFunction } from 'express'
import cors from 'cors'
import { createServer } from 'http'
import { loadConfig } from './config'
import { initDb, queryOne, closeDb } from './db'
import { runMigrations } from './migrate'
import { success, error } from './utils/result'
import { getErrorStatus, getSafeErrorMessage } from './utils/http'
import { setupWebSocket } from './ws'
import { settingsRouter, loadAgentConfig } from './routes/settings'
import tasksRouter from './routes/tasks'
import workspaceRouter from './routes/workspace'
import { orchestrator } from './services/session/agent-orchestrator'
import { registerBuiltinProviders, createAdapter } from './services/agent/provider-registry'
import { recoverInterruptedTasks } from './services/session/startup-recovery'
import { loadContentLimits, MAX_CONTENT_LIMIT } from './services/content-limit-service'

async function main() {
  const config = loadConfig()
  initDb(config.mysql)

  // 数据结构不完整时继续启动会产生不可恢复的半写入，迁移失败必须终止。
  await runMigrations()

  // Prompt and task-field ceilings are runtime settings and must be available before any Agent call.
  await loadContentLimits()

  // 恢复真正中断的运行；合法的 reviewing + paused 人工检查点会保留。
  await recoverInterruptedTasks()

  // 注册内置 Provider
  registerBuiltinProviders()

  // 注册 Agent 适配器（从数据库加载配置）
  const agentConfigs = await loadAgentConfig()
  for (const agentCfg of agentConfigs) {
    if (!agentCfg.enabled) {
      console.log(`[Startup] Agent ${agentCfg.role} (${agentCfg.name}) is disabled, skipping`)
      continue
    }

    const adapter = createAdapter(
      agentCfg.provider,
      agentCfg.role as 'A' | 'B' | 'C',
      agentCfg.cliPath,
      agentCfg.model
    )
    if (!adapter) {
      console.warn(`[Startup] Unknown provider: ${agentCfg.provider} for agent ${agentCfg.role}`)
      continue
    }

    if (adapter) {
      orchestrator.registerAgent(adapter)
      console.log(
        `[Startup] Registered agent ${agentCfg.role} (${agentCfg.name}) with ${agentCfg.provider}`
      )
    }
  }

  const app = express()
  const httpServer = createServer(app)

  // CORS 配置：从环境变量读取允许的来源，默认允许本地开发端口
  app.use(
    cors({
      origin: config.corsOrigin,
      credentials: true,
    })
  )
  // A create request can contain two independently configured long text fields. Reserve enough
  // transport space for both at the maximum setting, including worst-case JSON escaping.
  app.use(express.json({ limit: MAX_CONTENT_LIMIT * 16 }))

  // WebSocket
  const io = setupWebSocket(httpServer, config.corsOrigin)

  // API routes (V5)
  app.use('/api/v1/settings', settingsRouter)
  app.use('/api/v1/tasks', tasksRouter)
  app.use('/api/v1/workspace', workspaceRouter)

  // Health check
  app.get('/api/health', async (_req, res) => {
    try {
      const dbOk = await queryOne<{ ok: number }>('SELECT 1 AS ok')
      res.json(
        success({
          status: 'ok',
          database: dbOk ? 'connected' : 'error',
          projects: config.projects.map(p => p.project_id),
        })
      )
    } catch {
      res.status(500).json(error('Database connection failed'))
    }
  })

  app.use((_req, res) => {
    res.status(404).json(error('Route not found'))
  })

  // Unified error handler — returns JSON instead of Express default HTML.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = getErrorStatus(err)
    res.status(status).json(error(getSafeErrorMessage(err, 'Request failed')))
  })

  httpServer.listen(config.port, config.host, () => {
    console.log(`AI-Factory Manager listening on http://${config.host}:${config.port}`)
  })

  // 优雅关闭
  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`\n[Shutdown] Received ${signal}, shutting down gracefully...`)

    // 1. 停止所有全局/任务级 Agent 和验证进程
    try {
      await orchestrator.stop()
      console.log('[Shutdown] Stopped Agent and verification processes')
    } catch (err) {
      console.warn('[Shutdown] Error stopping agents:', err)
    }

    // 2. 关闭 WebSocket 和 HTTP 服务器
    await new Promise<void>(resolve => {
      io.close(() => {
        console.log('[Shutdown] WebSocket and HTTP servers closed')
        resolve()
      })
    })

    // 3. 关闭数据库连接池
    try {
      await closeDb()
      console.log('[Shutdown] Database pool closed')
    } catch (err) {
      console.warn('[Shutdown] Error closing database:', err)
    }

    console.log('[Shutdown] Complete')
    process.exit(0)
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

main().catch(err => {
  console.error('Failed to start AI-Factory Manager:', err)
  process.exit(1)
})
