import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const defaultFrontendRoot = resolve(scriptDirectory, '..')
const defaultBackendRoot = resolve(defaultFrontendRoot, '..', 'backend')
const ownerMarkerName = '.ai-factory-e2e-owner.json'

function parsePort(value, name) {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${name} must be an integer between 1 and 65535`)
  }
  return port
}

export function selectE2eDatabase(environment = process.env) {
  const configuredDatabase = environment.AI_FACTORY_MYSQL_DATABASE
  const database =
    environment.AI_FACTORY_E2E_MYSQL_DATABASE ||
    (configuredDatabase ? `${configuredDatabase}_e2e` : '')
  if (!/^[A-Za-z0-9_]+_e2e$/.test(database)) {
    throw new Error(
      'Set MySQL environment variables and use an AI_FACTORY_E2E_MYSQL_DATABASE ending in _e2e'
    )
  }
  if (database === configuredDatabase) {
    throw new Error(
      'Refusing to reset the configured application database for E2E tests'
    )
  }
  return database
}

export function createE2eRunContext({
  environment = process.env,
  frontendRoot = defaultFrontendRoot,
  backendRoot = defaultBackendRoot,
  processId = process.pid,
  timestamp = Date.now(),
  nonce = randomBytes(4).toString('hex')
} = {}) {
  const database = selectE2eDatabase(environment)
  const backendPort = parsePort(
    environment.AI_FACTORY_E2E_BACKEND_PORT || '3101',
    'AI_FACTORY_E2E_BACKEND_PORT'
  )
  const frontendPort = parsePort(
    environment.AI_FACTORY_E2E_FRONTEND_PORT || '5174',
    'AI_FACTORY_E2E_FRONTEND_PORT'
  )
  if (backendPort === frontendPort) {
    throw new Error('E2E backend and frontend ports must be different')
  }
  const runId = `runner-${processId}-${timestamp}-${nonce}`
  const artifactsDirectory = resolve(
    backendRoot,
    '.tmp-e2e',
    database,
    runId,
    'artifacts'
  )
  return {
    frontendRoot: resolve(frontendRoot),
    backendRoot: resolve(backendRoot),
    database,
    backendPort,
    frontendPort,
    backendUrl: `http://localhost:${backendPort}`,
    frontendUrl: `http://localhost:${frontendPort}`,
    runId,
    artifactsDirectory,
    runDirectory: dirname(artifactsDirectory),
    markerPath: join(dirname(artifactsDirectory), ownerMarkerName)
  }
}

function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve(true)
  return new Promise((resolvePromise) => {
    let settled = false
    const finish = (exited) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.off('exit', onExit)
      child.off('close', onExit)
      resolvePromise(exited)
    }
    const onExit = () => finish(true)
    const timer = setTimeout(() => finish(false), timeoutMs)
    child.once('exit', onExit)
    child.once('close', onExit)
  })
}

async function runBoundedUtility(executable, args, timeoutMs) {
  await new Promise((resolvePromise) => {
    const utility = spawn(executable, args, {
      windowsHide: true,
      stdio: 'ignore'
    })
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise()
    }
    utility.once('error', finish)
    utility.once('exit', finish)
    utility.once('close', finish)
    const timer = setTimeout(() => {
      try {
        utility.kill()
      } catch {
        // The exact helper already exited.
      }
      finish()
    }, timeoutMs)
  })
}

/** Terminate only the exact process tree rooted at the PID returned by spawn(). */
export async function terminateTrackedProcessTree(child, timeoutMs = 8_000) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return
  const pid = child.pid
  if (process.platform === 'win32') {
    // Direct compiled backend/preview processes have no shell wrapper. Give that exact child a
    // bounded direct termination first; managed desktops may deny taskkill even for descendants.
    try {
      child.kill('SIGTERM')
    } catch {
      // The process may have exited between checks.
    }
    if (await waitForChildExit(child, 750)) return
    // Escalation is scoped to the single PID returned by spawn; never enumerate or pattern-match.
    await runBoundedUtility(
      'taskkill.exe',
      ['/PID', String(pid), '/T', '/F'],
      3_000
    )
    if (await waitForChildExit(child, 1_500)) return
    try {
      child.kill('SIGKILL')
    } catch {
      // The tracked process already exited.
    }
    if (!(await waitForChildExit(child, Math.max(1_000, timeoutMs - 5_250)))) {
      throw new Error(`Tracked Windows process tree ${pid} did not exit`)
    }
    return
  }

  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try {
      child.kill('SIGTERM')
    } catch {
      return
    }
  }
  if (await waitForChildExit(child, Math.min(3_000, timeoutMs))) return
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // The tracked tree exited between checks.
    }
  }
  if (!(await waitForChildExit(child, Math.max(1_000, timeoutMs - 3_000)))) {
    throw new Error(`Tracked process group ${pid} did not exit`)
  }
}

function spawnTrackedNode(args, options) {
  return spawn(process.execPath, args, {
    ...options,
    detached: process.platform !== 'win32',
    windowsHide: true
  })
}

async function waitForHttp(url, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`E2E service exited before becoming ready: ${url}`)
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) })
      if (response.ok) return
      lastError = new Error(`HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100))
  }
  throw new Error(`Timed out waiting for E2E service ${url}`, {
    cause: lastError
  })
}

async function readTrackedOwnerMarker(context, backendPid) {
  const raw = JSON.parse(await readFile(context.markerPath, 'utf8'))
  if (
    raw?.version !== 1 ||
    raw.database !== context.database ||
    raw.runId !== context.runId ||
    raw.ownerPid !== backendPid ||
    typeof raw.ownerToken !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(raw.ownerToken)
  ) {
    throw new Error('E2E backend wrote an invalid artifact owner marker')
  }
  return { ownerPid: raw.ownerPid, ownerToken: raw.ownerToken }
}

async function waitForCommand(child) {
  return await new Promise((resolvePromise, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      resolvePromise(code ?? (signal ? 1 : 0))
    })
  })
}

export async function runE2e(
  cliArgs = process.argv.slice(2),
  environment = process.env
) {
  const context = createE2eRunContext({ environment })
  const commonEnvironment = { ...environment }
  let backend
  let frontend
  let playwright
  let ownerMarker
  let interruptedExitCode = 0
  let playwrightExitCode
  let cleanupError

  const interrupt = (signal) => {
    interruptedExitCode = signal === 'SIGINT' ? 130 : 143
    if (playwright)
      void terminateTrackedProcessTree(playwright).catch(() => undefined)
  }
  const onSigint = () => interrupt('SIGINT')
  const onSigterm = () => interrupt('SIGTERM')
  process.once('SIGINT', onSigint)
  process.once('SIGTERM', onSigterm)

  try {
    backend = spawnTrackedNode(['dist/e2e/start-e2e-server.js'], {
      cwd: context.backendRoot,
      env: {
        ...commonEnvironment,
        AI_FACTORY_E2E_MYSQL_DATABASE: context.database,
        AI_FACTORY_E2E_WORKSPACE_ARTIFACTS_DIR: context.artifactsDirectory,
        AI_FACTORY_MANAGER_PORT: String(context.backendPort),
        AI_FACTORY_CORS_ORIGIN: context.frontendUrl
      },
      stdio: 'ignore'
    })
    await waitForHttp(`${context.backendUrl}/api/health`, backend, 60_000)
    ownerMarker = await readTrackedOwnerMarker(context, backend.pid)

    frontend = spawnTrackedNode(
      [
        './node_modules/vite/bin/vite.js',
        'preview',
        '--config',
        'e2e/vite-preview.config.mjs',
        '--strictPort'
      ],
      {
        cwd: context.frontendRoot,
        env: {
          ...commonEnvironment,
          AI_FACTORY_E2E_BACKEND_URL: context.backendUrl,
          AI_FACTORY_FRONTEND_PORT: String(context.frontendPort)
        },
        stdio: 'ignore'
      }
    )
    await waitForHttp(context.frontendUrl, frontend, 30_000)

    playwright = spawnTrackedNode(
      ['./node_modules/@playwright/test/cli.js', 'test', ...cliArgs],
      {
        cwd: context.frontendRoot,
        env: {
          ...commonEnvironment,
          AI_FACTORY_E2E_EXTERNAL_SERVERS: '1',
          AI_FACTORY_E2E_MYSQL_DATABASE: context.database,
          AI_FACTORY_E2E_WORKSPACE_ARTIFACTS_DIR: context.artifactsDirectory,
          AI_FACTORY_E2E_BACKEND_PORT: String(context.backendPort),
          AI_FACTORY_E2E_FRONTEND_PORT: String(context.frontendPort)
        },
        stdio: 'inherit'
      }
    )
    playwrightExitCode = await waitForCommand(playwright)
  } finally {
    process.removeListener('SIGINT', onSigint)
    process.removeListener('SIGTERM', onSigterm)
    if (playwright) await terminateTrackedProcessTree(playwright)
    if (frontend) await terminateTrackedProcessTree(frontend)
    if (!ownerMarker && backend?.pid && existsSync(context.markerPath)) {
      ownerMarker = await readTrackedOwnerMarker(context, backend.pid)
    }
    if (backend) await terminateTrackedProcessTree(backend)

    if (ownerMarker) {
      const require = createRequire(import.meta.url)
      const { cleanupExitedOwnedE2eWorkspaceArtifactsDirectory } = require(
        join(context.backendRoot, 'dist', 'e2e', 'e2e-environment.js')
      )
      cleanupExitedOwnedE2eWorkspaceArtifactsDirectory({
        backendWorkingDirectory: context.backendRoot,
        database: context.database,
        artifactsDirectory: context.artifactsDirectory,
        ownerPid: ownerMarker.ownerPid,
        ownerToken: ownerMarker.ownerToken
      })
    }
    if (existsSync(context.runDirectory)) {
      cleanupError = new Error(
        `Marker-owned E2E run directory remains after cleanup: ${context.runId}`
      )
    }
  }
  if (cleanupError) throw cleanupError
  return interruptedExitCode || playwrightExitCode || 0
}

const isDirectExecution =
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isDirectExecution) {
  runE2e()
    .then((exitCode) => {
      process.exitCode = exitCode
    })
    .catch((error) => {
      console.error('[E2E runner] Failed:', error)
      process.exitCode = 1
    })
}
