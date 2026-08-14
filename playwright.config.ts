import { defineConfig, devices } from '@playwright/test'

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

export default defineConfig({
  testDir: './frontend/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [['list'], ['html', { outputFolder: 'frontend/playwright-report', open: 'never' }]],
  use: {
    baseURL: frontendUrl,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'npm run dev:e2e',
      cwd: './backend',
      env: {
        AI_FACTORY_E2E_MYSQL_DATABASE: e2eDatabase,
        AI_FACTORY_MANAGER_PORT: String(backendPort),
        AI_FACTORY_CORS_ORIGIN: frontendUrl,
      },
      url: `${backendUrl}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'npm run dev -- --strictPort',
      cwd: './frontend',
      env: {
        VITE_BACKEND_URL: backendUrl,
        AI_FACTORY_FRONTEND_PORT: String(frontendPort),
      },
      url: frontendUrl,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
})
