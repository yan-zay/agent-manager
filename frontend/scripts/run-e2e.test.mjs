import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import {
  createE2eRunContext,
  selectE2eDatabase,
  terminateTrackedProcessTree
} from './run-e2e.mjs'

describe('external E2E runner', () => {
  it('derives one isolated database and marker-owned artifact run', () => {
    const context = createE2eRunContext({
      environment: {
        AI_FACTORY_MYSQL_DATABASE: 'factory',
        AI_FACTORY_E2E_BACKEND_PORT: '4101',
        AI_FACTORY_E2E_FRONTEND_PORT: '6174'
      },
      frontendRoot: resolve('frontend-fixture'),
      backendRoot: resolve('backend-fixture'),
      processId: 42,
      timestamp: 1_700_000_000_000,
      nonce: 'a1b2c3d4'
    })
    assert.equal(context.database, 'factory_e2e')
    assert.equal(context.runId, 'runner-42-1700000000000-a1b2c3d4')
    assert.equal(
      context.artifactsDirectory,
      join(
        resolve('backend-fixture'),
        '.tmp-e2e',
        'factory_e2e',
        context.runId,
        'artifacts'
      )
    )
  })

  it('rejects missing, unsafe, and production database selections', () => {
    assert.throws(() => selectE2eDatabase({}), /ending in _e2e/)
    assert.throws(
      () =>
        selectE2eDatabase({
          AI_FACTORY_MYSQL_DATABASE: 'factory_e2e',
          AI_FACTORY_E2E_MYSQL_DATABASE: 'factory_e2e'
        }),
      /configured application database/
    )
  })

  it('terminates only the exact tracked process tree and observes exit', async () => {
    const child = spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      {
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: 'ignore'
      }
    )
    const pid = child.pid
    assert.ok(pid)
    try {
      await terminateTrackedProcessTree(child)
      assert.throws(() => process.kill(pid, 0))
    } finally {
      try {
        child.kill('SIGKILL')
      } catch {
        // Exact test child already exited.
      }
    }
  })
})
