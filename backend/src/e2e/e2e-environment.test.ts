import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  cleanupExitedOwnedE2eWorkspaceArtifactsDirectory,
  cleanupOwnedE2eWorkspaceArtifactsDirectory,
  E2E_ARTIFACT_OWNER_MARKER,
  prepareE2eWorkspaceArtifactsDirectory
} from './e2e-environment.js'

const DATABASE = 'test_e2e'

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

describe('E2E environment isolation', () => {
  it('creates and cleans only an owned run below backend/.tmp-e2e', async () => {
    const backendRoot = await mkdtemp(join(tmpdir(), 'ai-factory-e2e-env-'))
    try {
      const configured = join(
        backendRoot,
        '.tmp-e2e',
        DATABASE,
        'run-1',
        'artifacts'
      )
      const ownership = await prepareE2eWorkspaceArtifactsDirectory(
        backendRoot,
        DATABASE,
        configured
      )
      assert.equal(ownership.artifactsDirectory, configured)
      assert.equal(cleanupOwnedE2eWorkspaceArtifactsDirectory(ownership), true)
      assert.equal(await pathExists(ownership.runDirectory), false)
    } finally {
      await rm(backendRoot, { recursive: true, force: true })
    }
  })

  it('removes a stale marker-owned exact run on the next startup but preserves unowned data', async () => {
    const backendRoot = await mkdtemp(join(tmpdir(), 'ai-factory-e2e-env-'))
    try {
      const first = await prepareE2eWorkspaceArtifactsDirectory(
        backendRoot,
        DATABASE,
        join(backendRoot, '.tmp-e2e', DATABASE, 'stale-run', 'artifacts')
      )
      const staleMarker = JSON.parse(
        await readFile(first.markerPath, 'utf8')
      ) as {
        ownerPid: number
      }
      staleMarker.ownerPid = 2_147_483_647
      await writeFile(first.markerPath, JSON.stringify(staleMarker), 'utf8')

      const unownedRun = join(backendRoot, '.tmp-e2e', DATABASE, 'unowned-run')
      await mkdir(unownedRun, { recursive: true })
      await writeFile(join(unownedRun, 'keep.txt'), 'keep', 'utf8')

      const second = await prepareE2eWorkspaceArtifactsDirectory(
        backendRoot,
        DATABASE,
        join(backendRoot, '.tmp-e2e', DATABASE, 'next-run', 'artifacts')
      )
      assert.equal(await pathExists(first.runDirectory), false)
      assert.equal(await pathExists(unownedRun), true)
      assert.equal(cleanupOwnedE2eWorkspaceArtifactsDirectory(second), true)
    } finally {
      await rm(backendRoot, { recursive: true, force: true })
    }
  })

  it('rejects broad roots, outside paths, and mismatched database layouts', async () => {
    const backendRoot = await mkdtemp(join(tmpdir(), 'ai-factory-e2e-env-'))
    try {
      for (const configured of [
        join(backendRoot, '.tmp-e2e'),
        join(backendRoot, 'application-artifacts'),
        join(backendRoot, '.tmp-e2e', 'other_e2e', 'run-1', 'artifacts'),
        join(backendRoot, '.tmp-e2e', DATABASE, 'artifacts')
      ]) {
        await assert.rejects(
          prepareE2eWorkspaceArtifactsDirectory(
            backendRoot,
            DATABASE,
            configured
          ),
          /must match/
        )
      }
    } finally {
      await rm(backendRoot, { recursive: true, force: true })
    }
  })

  it('does not clean when the owner marker is modified', async () => {
    const backendRoot = await mkdtemp(join(tmpdir(), 'ai-factory-e2e-env-'))
    try {
      const ownership = await prepareE2eWorkspaceArtifactsDirectory(
        backendRoot,
        DATABASE,
        join(backendRoot, '.tmp-e2e', DATABASE, 'tampered-run', 'artifacts')
      )
      const markerPath = join(ownership.runDirectory, E2E_ARTIFACT_OWNER_MARKER)
      const marker = JSON.parse(await readFile(markerPath, 'utf8')) as {
        ownerToken: string
      }
      marker.ownerToken = '00000000-0000-0000-0000-000000000000'
      await writeFile(markerPath, JSON.stringify(marker), 'utf8')
      assert.equal(cleanupOwnedE2eWorkspaceArtifactsDirectory(ownership), false)
      assert.equal(await pathExists(ownership.runDirectory), true)
    } finally {
      await rm(backendRoot, { recursive: true, force: true })
    }
  })

  it('lets an external runner clean only after the exact marker owner has exited', async () => {
    const backendRoot = await mkdtemp(join(tmpdir(), 'ai-factory-e2e-env-'))
    try {
      const ownership = await prepareE2eWorkspaceArtifactsDirectory(
        backendRoot,
        DATABASE,
        join(backendRoot, '.tmp-e2e', DATABASE, 'external-run', 'artifacts')
      )
      assert.throws(
        () =>
          cleanupExitedOwnedE2eWorkspaceArtifactsDirectory({
            backendWorkingDirectory: backendRoot,
            database: DATABASE,
            artifactsDirectory: ownership.artifactsDirectory,
            ownerPid: ownership.marker.ownerPid,
            ownerToken: ownership.marker.ownerToken
          }),
        /still running/
      )

      const deadPid = 2_147_483_647
      const marker = JSON.parse(
        await readFile(ownership.markerPath, 'utf8')
      ) as {
        ownerPid: number
      }
      marker.ownerPid = deadPid
      await writeFile(ownership.markerPath, JSON.stringify(marker), 'utf8')
      assert.equal(
        cleanupExitedOwnedE2eWorkspaceArtifactsDirectory({
          backendWorkingDirectory: backendRoot,
          database: DATABASE,
          artifactsDirectory: ownership.artifactsDirectory,
          ownerPid: deadPid,
          ownerToken: ownership.marker.ownerToken
        }),
        'removed'
      )
      assert.equal(await pathExists(ownership.runDirectory), false)
      assert.equal(
        cleanupExitedOwnedE2eWorkspaceArtifactsDirectory({
          backendWorkingDirectory: backendRoot,
          database: DATABASE,
          artifactsDirectory: ownership.artifactsDirectory,
          ownerPid: deadPid,
          ownerToken: ownership.marker.ownerToken
        }),
        'already_absent'
      )
    } finally {
      await rm(backendRoot, { recursive: true, force: true })
    }
  })
})
