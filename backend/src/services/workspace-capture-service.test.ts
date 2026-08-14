import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExecutionVersion } from '../types/session.js'
import { collectWorkspaceArtifacts } from './evidence-bundle-service.js'
import { WorkspaceArtifactLimitError, workspaceArtifactPath } from './workspace-artifact-store.js'
import { captureWorkspaceSnapshot } from './workspace-capture-service.js'
import { getWorkspaceSnapshotManifestError } from './workspace-snapshot-service.js'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
}

function initializeRepository(prefix = 'ai-factory-capture-'): { root: string; base: string } {
  const root = mkdtempSync(join(tmpdir(), prefix))
  git(root, ['init'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'Test'])
  git(root, ['config', 'core.autocrlf', 'false'])
  writeFileSync(join(root, '.gitignore'), 'ignored.log\n')
  writeFileSync(join(root, 'tracked.txt'), 'base\n')
  git(root, ['add', '.gitignore', 'tracked.txt'])
  git(root, ['commit', '-m', 'base'])
  return { root, base: git(root, ['rev-parse', 'HEAD']) }
}

async function withArtifactRoot<T>(fn: (artifactRoot: string) => Promise<T>): Promise<T> {
  const artifactRoot = mkdtempSync(join(tmpdir(), 'ai-factory-artifacts-'))
  const previous = process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
  process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = artifactRoot
  try {
    return await fn(artifactRoot)
  } finally {
    if (previous === undefined) delete process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    else process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = previous
    rmSync(artifactRoot, { recursive: true, force: true })
  }
}

describe('workspace raw artifact capture', () => {
  it('fails closed without a persisted base commit or execute run id', async () => {
    const { root, base } = initializeRepository()
    try {
      await assert.rejects(
        captureWorkspaceSnapshot({ workingDirectory: root, runId: '1', maxArtifactBytes: 1024 }),
        /baseCommit/
      )
      await assert.rejects(
        captureWorkspaceSnapshot({ workingDirectory: root, baseCommit: base, maxArtifactBytes: 1024 }),
        /runId/
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('streams tracked and untracked originals into CAS and exports reproducible blobs', async () => {
    await withArtifactRoot(async () => {
      const { root, base } = initializeRepository()
      try {
        writeFileSync(join(root, 'tracked.txt'), 'changed\n')
        writeFileSync(join(root, 'untracked.bin'), Buffer.from([0, 1, 2, 3, 4]))
        writeFileSync(join(root, 'ignored.log'), 'explicitly excluded\n')
        const captured = await captureWorkspaceSnapshot({
          workingDirectory: root,
          baseCommit: base,
          runId: '8',
          maxArtifactBytes: 4 * 1024 * 1024
        })
        assert.match(
          captured.snapshotId || '',
          /^sha256:[a-f0-9]{64}$/,
          [
            ...captured.manifest.errors,
            getWorkspaceSnapshotManifestError(captured.manifest)
          ]
            .filter(Boolean)
            .join('; ') || 'workspace snapshot ID was not generated'
        )
        assert.equal(captured.manifest.complete, true)
        assert.equal(captured.manifest.runId, '8')
        assert.equal(captured.manifest.ignoredPolicy.ignoredPathCount, 1)
        assert.deepEqual(captured.untrackedFiles, ['untracked.bin'])
        const untrackedRef = captured.manifest.untracked[0].artifact
        assert.ok(untrackedRef)
        assert.deepEqual(readFileSync(workspaceArtifactPath(untrackedRef.sha256)), Buffer.from([0, 1, 2, 3, 4]))

        const version: ExecutionVersion = {
          version: 1,
          runId: '8',
          diff: captured.diffExcerpt,
          tests: 'pass',
          baseCommit: captured.manifest.baseCommit,
          headCommit: captured.manifest.headCommit,
          workspaceSnapshotId: captured.snapshotId,
          workspaceSnapshotManifest: captured.manifest,
          report: 'done',
          author: 'A',
          timestamp: new Date()
        }
        const exported = await collectWorkspaceArtifacts([version])
        assert.equal(
          Buffer.from(exported[untrackedRef.sha256].data, 'base64').toString('hex'),
          '0001020304'
        )
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  })

  it('aborts capture at the hard artifact byte boundary', async () => {
    await withArtifactRoot(async () => {
      const { root, base } = initializeRepository()
      try {
        writeFileSync(join(root, 'large.bin'), Buffer.alloc(128 * 1024, 7))
        await assert.rejects(
          captureWorkspaceSnapshot({
            workingDirectory: root,
            baseCommit: base,
            runId: '9',
            maxArtifactBytes: 1024
          }),
          WorkspaceArtifactLimitError
        )
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  })

  it('blocks nested dirty submodules instead of claiming a complete snapshot', async () => {
    await withArtifactRoot(async () => {
      const dependency = initializeRepository('ai-factory-submodule-source-')
      const project = initializeRepository('ai-factory-submodule-parent-')
      try {
        git(project.root, [
          '-c',
          'protocol.file.allow=always',
          'submodule',
          'add',
          dependency.root,
          'vendor/dependency'
        ])
        git(project.root, ['commit', '-am', 'add submodule'])
        const base = git(project.root, ['rev-parse', 'HEAD'])
        writeFileSync(join(project.root, 'vendor', 'dependency', 'tracked.txt'), 'dirty\n')
        await assert.rejects(
          captureWorkspaceSnapshot({
            workingDirectory: project.root,
            baseCommit: base,
            runId: '10',
            maxArtifactBytes: 4 * 1024 * 1024
          }),
          /dirty submodule/
        )
      } finally {
        rmSync(project.root, { recursive: true, force: true })
        rmSync(dependency.root, { recursive: true, force: true })
      }
    })
  })
})
