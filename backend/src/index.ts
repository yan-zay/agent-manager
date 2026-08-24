import './env.js'
import express, { Request, Response, NextFunction } from 'express'
import cors from 'cors'
import { createServer } from 'http'
import { loadConfig } from './config'
import { initDb, closeDb } from './db'
import { runMigrations } from './migrate'
import { error } from './utils/result'
import { getErrorStatus, getSafeErrorMessage } from './utils/http'
import { setupWebSocket } from './ws'
import { settingsRouter, loadAgentConfig } from './routes/settings'
import tasksRouter from './routes/tasks'
import workspaceRouter from './routes/workspace'
import { observabilityRouter } from './routes/observability'
import { governanceRouter } from './routes/governance'
import { deliveryRouter } from './routes/delivery'
import { recommendationsRouter } from './routes/recommendations'
import { systemRouter } from './routes/system'
import { evidenceReferencesRouter } from './routes/evidence-references'
import { orchestrator } from './services/session/agent-orchestrator'
import {
  registerBuiltinProviders,
  createAdapter
} from './services/agent/provider-registry'
import {
  recoverInterruptedTasks,
  startInterruptedTaskRecoverySweeper
} from './services/session/startup-recovery'
import { loadContentLimits } from './services/content-limit-service'
import { loadIterationConfig } from './services/iteration-config-service'
import { getRuntimeResourceLimits } from './services/resource-governor'
import { recoverStaleAgentQueueEntries } from './services/agent-invocation-service'
import { cleanupStalePromptFiles } from './services/temp-prompt-files'
import {
  createContentLengthGate,
  requestSizeErrorHandler
} from './middleware/request-limits'
import {
  createControlSessionHandler,
  createControlToken,
  requireLocalControl
} from './security/local-control'
import { createLocalWriteRateLimiter } from './security/local-rate-limit'
import { attachRequestContext } from './security/request-context'
import { observeHttpRequests } from './middleware/observability-http'
import { sessionManager } from './services/session/session-manager'
import {
  registerShutdownSignalHandlers,
  runShutdownWithDeadline
} from './services/shutdown-sequence'
import {
  createLivenessHandler,
  createReadinessHandler
} from './services/observability/health'
import { recordOperationalEvent } from './services/observability/operational-events'
import { writeStructuredLog } from './services/observability/structured-logger'
import {
  logRuntimeError,
  logRuntimeWarning
} from './services/observability/runtime-log'
import { startSloEvaluator } from './services/observability/slo-service'
import { recoverTaskWorktrees } from './services/task-worktree-service'
import { reconcileVerificationProfilePaths } from './services/verification-baseline-service'
import { ensureBuiltinGovernancePacks } from './services/governance-pack-service'

function reportWorktreeRecovery(
  stage: 'pre_run_recovery' | 'post_run_recovery' | 'periodic_post_run_recovery',
  result: { ready: number; recoveryRequired: number; removed: number }
): void {
  if (result.recoveryRequired === 0 && result.removed === 0) return
  writeStructuredLog({
    level: 'warn',
    eventType: 'startup.worktree_recovery_completed',
    phase: 'startup',
    attributes: {
      stage,
      ready: result.ready,
      recoveryRequired: result.recoveryRequired,
      removed: result.removed
    }
  })
}

async function main() {
  const config = loadConfig()
  const resourceLimits = getRuntimeResourceLimits()
  initDb(config.mysql)

  // 数据结构不完整时继续启动会产生不可恢复的半写入，迁移失败必须终止。
  await runMigrations()
  await ensureBuiltinGovernancePacks()

  // Pre-canonicalization releases could persist the same repository under slash/case/symlink
  // aliases. Merge those rows before any run can evaluate or lock a Verification Profile.
  const reconciledVerificationProfiles = await reconcileVerificationProfilePaths()
  if (reconciledVerificationProfiles > 0) {
    writeStructuredLog({
      level: 'warn',
      eventType: 'startup.verification_profile_paths_reconciled',
      phase: 'startup',
      attributes: { reconciledVerificationProfiles }
    })
  }

  // First observe worktree state without pre-empting a possibly live writer. A missing managed
  // path remains fail-closed until run/lease recovery below proves that the writer is gone.
  reportWorktreeRecovery('pre_run_recovery', await recoverTaskWorktrees())

  const recoveredQueueEntries = await recoverStaleAgentQueueEntries()
  if (recoveredQueueEntries > 0) {
    writeStructuredLog({
      level: 'warn',
      eventType: 'startup.stale_agent_queue_recovered',
      phase: 'startup',
      attributes: { recoveredQueueEntries }
    })
  }

  const repairedLegacyTasks =
    await sessionManager.repairLegacyAuthorizationGaps()
  if (repairedLegacyTasks > 0) {
    writeStructuredLog({
      level: 'warn',
      eventType: 'startup.legacy_authorization_repaired',
      phase: 'startup',
      attributes: { repairedLegacyTasks }
    })
  }

  // Prompt and task-field ceilings are runtime settings and must be available before any Agent call.
  await loadContentLimits()

  // Load persisted loop limits before any task can start an Agent invocation.
  orchestrator.setIterationConfig(await loadIterationConfig())

  // 恢复真正中断的运行；合法的 reviewing + paused 人工检查点会保留。
  try {
    await recoverInterruptedTasks()
    // Git cleanup may have committed before its metadata transaction. The first scan correctly
    // leaves that scene untouched while a run/lease exists; after run recovery, converge it in
    // the same startup instead of requiring a second restart.
    reportWorktreeRecovery('post_run_recovery', await recoverTaskWorktrees())
  } catch (recoveryError) {
    await recordOperationalEvent({
      level: 'error',
      eventType: 'recovery.failure',
      error: recoveryError
    })
    throw recoveryError
  }
  // 新进程不能抢占仍未过期、可能由其他活实例持有的 lease。周期 sweep 会在旧进程
  // 停止 heartbeat 且 TTL 到期后自动收口，避免一次性启动扫描留下永久 executing。
  const interruptedTaskRecoverySweeper = startInterruptedTaskRecoverySweeper({
    recover: async store => {
      const recovered = await recoverInterruptedTasks(store)
      // A lease can still be valid at process start and expire only during a later sweep. Couple
      // every durable-run sweep with worktree convergence so no missing path remains bound after
      // the writer is finally fenced and cancelled.
      reportWorktreeRecovery('periodic_post_run_recovery', await recoverTaskWorktrees())
      return recovered
    },
    onError: (recoveryError) => {
      void recordOperationalEvent({
        level: 'error',
        eventType: 'recovery.failure',
        error: recoveryError
      })
    }
  })
  const sloEvaluator = await startSloEvaluator()
  void sloEvaluator.evaluateNow().catch((evaluationError) =>
    recordOperationalEvent({
      level: 'error',
      eventType: 'slo.evaluation_failed',
      error: evaluationError
    })
  )

  // 注册内置 Provider
  registerBuiltinProviders()

  const sweptPromptFiles = cleanupStalePromptFiles(
    resourceLimits.promptFileMaxAgeMs,
    config.projects.map((project) => project.repo_path).filter(Boolean)
  )
  if (sweptPromptFiles > 0) {
    console.log(
      `[Startup] Removed ${sweptPromptFiles} stale temporary prompt file(s)`
    )
  }

  // 注册 Agent 适配器（从数据库加载配置）
  const agentConfigs = await loadAgentConfig()
  for (const agentCfg of agentConfigs) {
    if (!agentCfg.enabled) {
      writeStructuredLog({
        eventType: 'startup.agent_disabled',
        provider: agentCfg.provider,
        attributes: { role: agentCfg.role }
      })
      continue
    }

    const adapter = createAdapter(
      agentCfg.provider,
      agentCfg.role as 'A' | 'B' | 'C',
      agentCfg.cliPath,
      agentCfg.model,
      {
        reasoningEffort: agentCfg.reasoningEffort,
        serviceTier: agentCfg.serviceTier
      }
    )
    if (!adapter) {
      logRuntimeWarning({
        eventType: 'startup.agent_provider_unsupported',
        attributes: { role: agentCfg.role }
      })
      continue
    }

    if (adapter) {
      orchestrator.registerAgent(adapter)
      writeStructuredLog({
        eventType: 'startup.agent_registered',
        provider: agentCfg.provider,
        model: agentCfg.model,
        attributes: { role: agentCfg.role }
      })
    }
  }

  const app = express()
  const httpServer = createServer(app)
  const localControl = {
    token: createControlToken(process.env.AI_FACTORY_CONTROL_TOKEN),
    corsOrigin: config.corsOrigin
  }

  // CORS 配置：从环境变量读取允许的来源，默认允许本地开发端口
  app.use(attachRequestContext)
  app.use(observeHttpRequests)
  app.use(
    cors({
      origin: config.corsOrigin,
      credentials: true
    })
  )
  // A hard transport ceiling is independent of mutable task-field settings. Content-Length is
  // rejected before parser allocation; chunked bodies are still capped by the JSON parser.
  app.use(createContentLengthGate(resourceLimits.requestBodyBytes))
  app.use(express.json({ limit: resourceLimits.requestBodyBytes }))
  app.use(requestSizeErrorHandler)

  // The token bootstrap is origin-checked and intentionally read-only. All subsequent
  // state-changing API calls and WebSocket handshakes must present this process-local secret.
  app.get('/api/v1/control-session', createControlSessionHandler(localControl))
  app.use('/api/v1', requireLocalControl(localControl))
  app.use(
    '/api/v1',
    createLocalWriteRateLimiter({
      windowMs: 60_000,
      maximumWrites: resourceLimits.localWriteRequestsPerMinute
    })
  )

  // WebSocket
  const io = setupWebSocket(httpServer, localControl)

  // API routes (V5)
  app.use('/api/v1/settings', settingsRouter)
  app.use('/api/v1/tasks', tasksRouter)
  app.use('/api/v1/workspace', workspaceRouter)
  app.use('/api/v1/observability', observabilityRouter)
  app.use('/api/v1/governance', governanceRouter)
  app.use('/api/v1/deliveries', deliveryRouter)
  app.use('/api/v1/recommendations', recommendationsRouter)
  app.use('/api/v1/system', systemRouter)
  app.use('/api/v1/evidence', evidenceReferencesRouter)

  // Liveness has no dependencies; readiness is a traffic-admission check and includes MySQL.
  let shuttingDown = false
  app.get('/api/health', createLivenessHandler())
  app.get(
    '/api/ready',
    createReadinessHandler(() => !shuttingDown)
  )

  app.use((_req, res) => {
    res.status(404).json(error('Route not found'))
  })

  // Unified error handler — returns JSON instead of Express default HTML.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = getErrorStatus(err)
    res.status(status).json(error(getSafeErrorMessage(err, 'Request failed')))
  })

  httpServer.listen(config.port, config.host, () => {
    console.log(
      `AI-Factory Manager listening on http://${config.host}:${config.port}`
    )
  })

  // 优雅关闭
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`\n[Shutdown] Received ${signal}, shutting down gracefully...`)

    try {
      interruptedTaskRecoverySweeper.stop()
      sloEvaluator.stop()
      await runShutdownWithDeadline(
        resourceLimits.shutdownTimeoutMs,
        async () => {
          // 1. 停止所有全局/任务级 Agent 和验证进程，并等待 supervisor 确认退出。
          try {
            await orchestrator.stop()
            console.log('[Shutdown] Stopped Agent and verification processes')
          } catch (err) {
            logRuntimeWarning({
              eventType: 'shutdown.agent_stop_failed',
              phase: 'shutdown',
              error: err,
              attributes: { operation: 'stop_agents' }
            })
          }

          // 2. 关闭 WebSocket 和 HTTP 服务器
          await new Promise<void>((resolve) => {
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
            logRuntimeWarning({
              eventType: 'shutdown.database_close_failed',
              phase: 'shutdown',
              error: err,
              attributes: { operation: 'close_database' }
            })
          }
        }
      )
      console.log('[Shutdown] Complete')
      process.exitCode = 0
    } catch (err) {
      logRuntimeError({
        eventType: 'shutdown.forced_exit',
        phase: 'shutdown',
        error: err
      })
      process.exitCode = 1
    } finally {
      // A hard deadline cannot rely on outstanding handles eventually draining.
      process.exit(process.exitCode || 0)
    }
  }

  registerShutdownSignalHandlers(shutdown)
}

main().catch((err) => {
  logRuntimeError({
    eventType: 'startup.failed',
    phase: 'startup',
    error: err
  })
  process.exit(1)
})
