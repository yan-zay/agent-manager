import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExecutionVersion } from '../types/session.js'
import { collectWorkspaceArtifacts } from './evidence-bundle-service.js'
import {
  WorkspaceArtifactLimitError,
  WorkspaceArtifactWriter,
  workspaceArtifactPath
} from './workspace-artifact-store.js'
import {
  captureWorkspaceSnapshot,
  runGitArtifact,
  runGitBytes
} from './workspace-capture-service.js'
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
  const artifactContainer = mkdtempSync(join(tmpdir(), 'ai-factory-artifacts-'))
  // Keep the actual CAS root absent until the first capture. This exercises the production
  // startup path where writer initialization must finish before a fast Git child can emit output.
  const artifactRoot = join(artifactContainer, 'nested', 'sha256')
  const previous = process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
  process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = artifactRoot
  try {
    return await fn(artifactRoot)
  } finally {
    if (previous === undefined) delete process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR
    else process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR = previous
    rmSync(artifactContainer, { recursive: true, force: true })
  }
}

function temporaryCaptureFiles(artifactRoot: string): string[] {
  if (!existsSync(artifactRoot)) return []
  return readdirSync(artifactRoot)
    .filter(name => name.startsWith('.capture-') && name.endsWith('.tmp'))
    .sort()
}

describe('workspace raw artifact capture', () => {
  it('scrubs manager and provider secrets from repository tool children', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'repository-tool-environment-'))
    const names = [
      'OPENAI_API_KEY',
      'AI_FACTORY_CONTROL_TOKEN',
      'AI_FACTORY_MYSQL_PASSWORD',
      'AI_FACTORY_ENV_CANARY'
    ] as const
    const previous = new Map(names.map(name => [name, process.env[name]]))
    try {
      for (const name of names) process.env[name] = `secret-for-${name}`
      const output = await runGitBytes(
        directory,
        [
          '-e',
          `console.log(JSON.stringify({
            openai: 'OPENAI_API_KEY' in process.env,
            control: 'AI_FACTORY_CONTROL_TOKEN' in process.env,
            mysql: 'AI_FACTORY_MYSQL_PASSWORD' in process.env,
            canary: 'AI_FACTORY_ENV_CANARY' in process.env,
            path: Boolean(process.env.PATH || process.env.Path)
          }))`
        ],
        1024,
        process.execPath
      )
      assert.deepEqual(JSON.parse(output.toString('utf8')), {
        openai: false,
        control: false,
        mysql: false,
        canary: false,
        path: true
      })
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      rmSync(directory, { recursive: true, force: true })
    }
  })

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

  it('drains spawn and output-limit failures without leaking temp artifacts', async () => {
    await withArtifactRoot(async artifactRoot => {
      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown) => unhandled.push(reason)
      process.on('unhandledRejection', onUnhandled)
      try {
        await assert.rejects(
          runGitArtifact(
            artifactRoot,
            ['--version'],
            'application/octet-stream',
            1024,
            0,
            join(artifactRoot, 'missing-git-executable')
          ),
          (error: unknown) =>
            (error as NodeJS.ErrnoException).code === 'ENOENT'
        )
        assert.deepEqual(temporaryCaptureFiles(artifactRoot), [])

        await assert.rejects(
          runGitBytes(
            join(artifactRoot, 'missing-working-directory'),
            ['--version']
          ),
          (error: unknown) =>
            (error as NodeJS.ErrnoException).code === 'ENOENT'
        )
        await assert.rejects(
          runGitBytes(artifactRoot, ['--version'], 1),
          /git structured output exceeded 1 bytes/
        )

        await assert.rejects(
          runGitArtifact(
            artifactRoot,
            ['--version'],
            'application/octet-stream',
            1
          ),
          WorkspaceArtifactLimitError
        )
        await new Promise(resolve => setImmediate(resolve))
      } finally {
        process.removeListener('unhandledRejection', onUnhandled)
      }
      assert.deepEqual(unhandled, [])
      assert.deepEqual(temporaryCaptureFiles(artifactRoot), [])
    })
  })

  it('keeps finish failure cleanup retryable and preserves a committed artifact', async () => {
    await withArtifactRoot(async artifactRoot => {
      const failingPayload = Buffer.from('finish-failure')
      const failingWriter = new WorkspaceArtifactWriter(
        'application/octet-stream',
        1024
      )
      await failingWriter.initialize()
      await failingWriter.write(failingPayload)
      const failingSha256 = createHash('sha256')
        .update(failingPayload)
        .digest('hex')
      const blockedHashDirectory = join(
        artifactRoot,
        failingSha256.slice(0, 2)
      )
      writeFileSync(blockedHashDirectory, 'not a directory')

      await assert.rejects(failingWriter.finish())
      assert.equal(temporaryCaptureFiles(artifactRoot).length, 1)
      await failingWriter.abort()
      assert.deepEqual(temporaryCaptureFiles(artifactRoot), [])
      rmSync(blockedHashDirectory, { force: true })

      const closeFailingWriter = new WorkspaceArtifactWriter(
        'application/octet-stream',
        1024
      )
      await closeFailingWriter.initialize()
      await closeFailingWriter.write(Buffer.from('close-failure'))
      const internalHandle = (
        closeFailingWriter as unknown as {
          handle?: { close(): Promise<void> }
        }
      ).handle
      assert.ok(internalHandle)
      const originalClose = internalHandle.close.bind(internalHandle)
      internalHandle.close = async () => {
        throw new Error('injected close failure')
      }
      await assert.rejects(closeFailingWriter.abort(), /injected close failure/)
      assert.deepEqual(temporaryCaptureFiles(artifactRoot), [])
      internalHandle.close = originalClose
      await closeFailingWriter.abort()

      const successfulWriter = new WorkspaceArtifactWriter(
        'application/octet-stream',
        1024
      )
      await successfulWriter.initialize()
      await successfulWriter.write(Buffer.from('committed'))
      const stored = await successfulWriter.finish()
      await successfulWriter.abort()
      await successfulWriter.abort()
      assert.equal(existsSync(stored.path), true)
      assert.deepEqual(temporaryCaptureFiles(artifactRoot), [])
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
