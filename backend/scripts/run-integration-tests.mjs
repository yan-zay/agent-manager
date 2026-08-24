import { randomBytes } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const backendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const integrationRoot = join(backendRoot, 'src', 'integration')
const testFiles = (await readdir(integrationRoot))
  .filter(name => name.endsWith('.integration.ts'))
  .sort()
  .map(name => relative(backendRoot, join(integrationRoot, name)))

if (testFiles.length === 0) {
  throw new Error('No integration test files found')
}

const runId = `${process.pid}_${randomBytes(4).toString('hex')}`
const tsxCli = join(backendRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const child = spawn(
  process.execPath,
  [tsxCli, '--test', '--test-isolation=process', ...testFiles],
  {
    cwd: backendRoot,
    env: {
      ...process.env,
      AI_FACTORY_INTEGRATION_RUN_ID: runId
    },
    stdio: 'inherit',
    windowsHide: true
  }
)

for (const [signal, exitCode] of [
  ['SIGINT', 130],
  ['SIGTERM', 143]
]) {
  process.on(signal, () => {
    process.exitCode = exitCode
    child.kill(signal)
  })
}

child.on('error', error => {
  throw error
})

child.on('exit', (code, signal) => {
  process.exitCode = process.exitCode || code || (signal ? 1 : 0)
})
