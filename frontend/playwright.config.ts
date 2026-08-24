import { defineConfig, devices } from '@playwright/test'
import { isAbsolute, resolve } from 'node:path'

const backendPort = Number(process.env.AI_FACTORY_E2E_BACKEND_PORT || '3101')
const frontendPort = Number(process.env.AI_FACTORY_E2E_FRONTEND_PORT || '5174')
const configuredDatabase = process.env.AI_FACTORY_MYSQL_DATABASE
const e2eDatabase =
  process.env.AI_FACTORY_E2E_MYSQL_DATABASE ||
  (configuredDatabase ? `${configuredDatabase}_e2e` : '')

if (!/^[A-Za-z0-9_]+_e2e$/.test(e2eDatabase)) {
  throw new Error(
    'Set MySQL environment variables and use an AI_FACTORY_E2E_MYSQL_DATABASE ending in _e2e'
  )
}

const backendUrl = `http://localhost:${backendPort}`
const frontendUrl = `http://localhost:${frontendPort}`
const browserChannel = process.env.AI_FACTORY_E2E_BROWSER_CHANNEL?.trim()
const browserExecutablePath =
  process.env.AI_FACTORY_E2E_BROWSER_EXECUTABLE_PATH?.trim()
const externalServersValue = process.env.AI_FACTORY_E2E_EXTERNAL_SERVERS?.trim()

if (browserChannel && browserExecutablePath) {
  throw new Error(
    'Set only one of AI_FACTORY_E2E_BROWSER_CHANNEL or AI_FACTORY_E2E_BROWSER_EXECUTABLE_PATH'
  )
}
if (browserExecutablePath && !isAbsolute(browserExecutablePath)) {
  throw new Error(
    'AI_FACTORY_E2E_BROWSER_EXECUTABLE_PATH must be an absolute path'
  )
}
if (externalServersValue && externalServersValue !== '1') {
  throw new Error('AI_FACTORY_E2E_EXTERNAL_SERVERS must be 1 when provided')
}
const useExternalServers = externalServersValue === '1'

// Keep CI and ordinary local runs on Playwright's pinned Chromium. A developer may explicitly
// select an installed browser when the managed desktop sandbox cannot execute binaries from the
// user-scoped Playwright cache.
const localBrowserUse = browserExecutablePath
  ? { launchOptions: { executablePath: browserExecutablePath } }
  : browserChannel
    ? { channel: browserChannel }
    : {}
const e2eArtifactsDirectory =
  process.env.AI_FACTORY_E2E_WORKSPACE_ARTIFACTS_DIR?.trim() ||
  resolve(
    '../backend/.tmp-e2e',
    e2eDatabase,
    `${process.pid}-${Date.now()}`,
    'artifacts'
  )

export default defineConfig({
  testDir: './e2e',
  // The suite shares one resettable database and one backend/frontend pair.
  // Serial workers keep that shared environment deterministic on every platform.
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: frontendUrl,
    trace: 'on-first-retry'
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], ...localBrowserUse }
    }
  ],
  ...(useExternalServers
    ? {}
    : {
        webServer: [
          {
            command: 'node dist/e2e/start-e2e-server.js',
            cwd: '../backend',
            env: {
              AI_FACTORY_E2E_MYSQL_DATABASE: e2eDatabase,
              AI_FACTORY_E2E_WORKSPACE_ARTIFACTS_DIR: e2eArtifactsDirectory,
              AI_FACTORY_MANAGER_PORT: String(backendPort),
              AI_FACTORY_CORS_ORIGIN: frontendUrl
            },
            url: `${backendUrl}/api/health`,
            reuseExistingServer: false,
            timeout: 60_000
          },
          {
            command:
              'node ./node_modules/vite/bin/vite.js preview --config e2e/vite-preview.config.mjs --strictPort',
            cwd: '.',
            env: {
              AI_FACTORY_E2E_BACKEND_URL: backendUrl,
              AI_FACTORY_FRONTEND_PORT: String(frontendPort)
            },
            url: frontendUrl,
            reuseExistingServer: false,
            timeout: 30_000
          }
        ]
      })
})
