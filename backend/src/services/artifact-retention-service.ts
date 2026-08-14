import { createHash, randomUUID } from 'node:crypto'
import { constants, type Dirent } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { query, withNamedDatabaseLock, withTransaction } from '../db.js'
import { getWorkspaceArtifactRoot, workspaceArtifactPath } from './workspace-artifact-store.js'
import { recordLifecycleOperation } from './task-history-store.js'

const SHA256_HEX = /^[a-f0-9]{64}$/
const GC_LOCK = 'ai-factory-manager:artifact-gc'

export const DATA_RETENTION_POLICY = Object.freeze({
  version: '1',
  referencedArtifacts: 'retain_while_referenced',
  unreferencedGraceHours: 24 * 7,
  migrationRollbackDays: 30,
  destructiveGc: 'offline_explicit_confirmation_only'
})

export interface ArtifactGcCandidate {
  sha256: string
  sizeBytes: number
  modifiedAt: Date
  path: string
}

export interface ArtifactGcPlan {
  generatedAt: string
  gracePeriodHours: number
  referencedCount: number
  retainedCount: number
  candidateBytes: number
  candidates: ArtifactGcCandidate[]
}

export interface ArtifactGcResult extends ArtifactGcPlan {
  operationId: string
  dryRun: boolean
  quarantined: number
  quarantinedBytes: number
  trashPath?: string
}

interface ArtifactPolicyRow {
  sha256: string
  retention_until: string | Date | null
}

function assertWithinRoot(path: string, root: string): void {
  const rel = relative(resolve(root), resolve(path))
  if (!rel || rel.startsWith('..') || rel.includes(':')) {
    throw new Error(`Artifact GC target escaped its root: ${path}`)
  }
}

async function listReferencedHashes(): Promise<Set<string>> {
  const rows = await query<{ sha256: string }>(
    `SELECT sha256 FROM task_workspace_artifacts
     UNION
     SELECT artifact_sha256 AS sha256 FROM task_history_records WHERE artifact_sha256 IS NOT NULL
     UNION
     SELECT artifact_sha256 AS sha256 FROM task_imported_evidence`
  )
  return new Set(rows.map(row => row.sha256))
}

async function listArtifactFiles(root: string): Promise<ArtifactGcCandidate[]> {
  let prefixes: Dirent[]
  try {
    prefixes = await readdir(root, { withFileTypes: true, encoding: 'utf8' })
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const candidates: ArtifactGcCandidate[] = []
  for (const prefix of prefixes) {
    if (!prefix.isDirectory() || !/^[a-f0-9]{2}$/.test(prefix.name)) continue
    const prefixPath = join(root, prefix.name)
    const entries = await readdir(prefixPath, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile() || !SHA256_HEX.test(entry.name) || !entry.name.startsWith(prefix.name)) {
        continue
      }
      const path = join(prefixPath, entry.name)
      assertWithinRoot(path, root)
      const info = await lstat(path)
      if (!info.isFile() || info.isSymbolicLink()) continue
      candidates.push({
        sha256: entry.name,
        sizeBytes: info.size,
        modifiedAt: info.mtime,
        path
      })
    }
  }
  return candidates.sort((left, right) =>
    left.sha256 < right.sha256 ? -1 : left.sha256 > right.sha256 ? 1 : 0
  )
}

export async function planArtifactGc(
  gracePeriodHours = DATA_RETENTION_POLICY.unreferencedGraceHours
): Promise<ArtifactGcPlan> {
  if (!Number.isInteger(gracePeriodHours) || gracePeriodHours < 1 || gracePeriodHours > 24 * 365) {
    throw new Error('Artifact GC grace period must be between 1 hour and 365 days')
  }
  const [referenced, policies, files] = await Promise.all([
    listReferencedHashes(),
    query<ArtifactPolicyRow>('SELECT sha256, retention_until FROM content_artifacts'),
    listArtifactFiles(getWorkspaceArtifactRoot())
  ])
  const now = Date.now()
  const cutoff = now - gracePeriodHours * 60 * 60 * 1000
  const retained = new Set(
    policies
      .filter(row => row.retention_until && new Date(row.retention_until).getTime() > now)
      .map(row => row.sha256)
  )
  const candidates = files.filter(
    file =>
      !referenced.has(file.sha256) &&
      !retained.has(file.sha256) &&
      file.modifiedAt.getTime() < cutoff
  )
  return {
    generatedAt: new Date(now).toISOString(),
    gracePeriodHours,
    referencedCount: referenced.size,
    retainedCount: retained.size,
    candidateBytes: candidates.reduce((sum, item) => sum + item.sizeBytes, 0),
    candidates
  }
}

export async function runArtifactGc(input: {
  execute?: boolean
  purgeTrash?: boolean
  /** Destructive source removal is allowed only while the control plane is stopped. */
  offlineConfirmed?: boolean
  gracePeriodHours?: number
} = {}): Promise<ArtifactGcResult> {
  const plan = await planArtifactGc(input.gracePeriodHours)
  const operationId = randomUUID()
  if (!input.execute) {
    return {
      ...plan,
      operationId,
      dryRun: true,
      quarantined: 0,
      quarantinedBytes: 0
    }
  }
  if (input.purgeTrash && input.offlineConfirmed !== true) {
    throw new Error('Destructive artifact GC requires offlineConfirmed=true')
  }
  return withNamedDatabaseLock(GC_LOCK, 0, async () => {
    const currentReferences = await listReferencedHashes()
    const root = getWorkspaceArtifactRoot()
    const trashPath = join(root, '.trash', operationId)
    assertWithinRoot(trashPath, root)
    await mkdir(trashPath, { recursive: true, mode: 0o700 })
    await recordLifecycleOperation({
      operationType: 'artifact_gc',
      operationId,
      status: 'started',
      details: { gracePeriodHours: plan.gracePeriodHours, candidates: plan.candidates.length }
    })
    const moved: ArtifactGcCandidate[] = []
    try {
      if (!input.purgeTrash) {
        for (const candidate of plan.candidates) {
          if (currentReferences.has(candidate.sha256)) continue
          const source = workspaceArtifactPath(candidate.sha256)
          const destination = join(trashPath, candidate.sha256)
          assertWithinRoot(source, root)
          assertWithinRoot(destination, root)
          await copyFile(source, destination, constants.COPYFILE_EXCL).catch(error => {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          })
          moved.push(candidate)
        }
        await recordLifecycleOperation({
          operationType: 'artifact_gc',
          operationId,
          status: 'completed',
          details: {
            stagedCopies: moved.length,
            bytes: moved.reduce((sum, item) => sum + item.sizeBytes, 0),
            sourceFilesRetained: true,
            trashPath
          }
        })
        return {
          ...plan,
          operationId,
          dryRun: false,
          quarantined: moved.length,
          quarantinedBytes: moved.reduce((sum, item) => sum + item.sizeBytes, 0),
          trashPath
        }
      }
      for (const candidate of plan.candidates) {
        if (currentReferences.has(candidate.sha256)) continue
        const source = workspaceArtifactPath(candidate.sha256)
        assertWithinRoot(source, root)
        const current = await lstat(source).catch(() => undefined)
        if (!current?.isFile() || current.isSymbolicLink()) continue
        const destination = join(trashPath, candidate.sha256)
        assertWithinRoot(destination, root)
        await rename(source, destination)
        moved.push(candidate)
      }
      const keptInTrash: ArtifactGcCandidate[] = []
      await withTransaction(async client => {
        for (const candidate of moved) {
          const liveReference = await client.queryOne<{ referenced: string | number }>(
            `SELECT (
               EXISTS(SELECT 1 FROM task_workspace_artifacts WHERE sha256 = ?) OR
               EXISTS(SELECT 1 FROM task_history_records WHERE artifact_sha256 = ?) OR
               EXISTS(SELECT 1 FROM task_imported_evidence WHERE artifact_sha256 = ?)
             ) AS referenced`,
            [candidate.sha256, candidate.sha256, candidate.sha256]
          )
          if (Number(liveReference?.referenced || 0) !== 0) {
            await mkdir(dirname(candidate.path), { recursive: true, mode: 0o700 })
            await rename(join(trashPath, candidate.sha256), candidate.path)
            continue
          }
          await client.execute(
            `DELETE FROM content_artifacts
             WHERE sha256 = ? AND (retention_until IS NULL OR retention_until <= UTC_TIMESTAMP(3))`,
            [candidate.sha256]
          )
          keptInTrash.push(candidate)
        }
      })
      if (input.purgeTrash) await rm(trashPath, { recursive: true, force: true })
      await recordLifecycleOperation({
        operationType: 'artifact_gc',
        operationId,
        status: 'completed',
        details: {
          quarantined: keptInTrash.length,
          bytes: keptInTrash.reduce((sum, item) => sum + item.sizeBytes, 0),
          trashPurged: input.purgeTrash === true
        }
      })
      return {
        ...plan,
        operationId,
        dryRun: false,
        quarantined: keptInTrash.length,
        quarantinedBytes: keptInTrash.reduce((sum, item) => sum + item.sizeBytes, 0),
        ...(input.purgeTrash ? {} : { trashPath })
      }
    } catch (error) {
      // Quarantine is deliberately recoverable. Best-effort restore preserves data if bookkeeping
      // fails after a rename.
      if (input.purgeTrash) {
        for (const candidate of moved.reverse()) {
          const quarantined = join(trashPath, candidate.sha256)
          try {
            await mkdir(dirname(candidate.path), { recursive: true, mode: 0o700 })
            await rename(quarantined, candidate.path)
          } catch {
            // Leave the explicit trash path in the failed operation record for manual recovery.
          }
        }
      }
      await recordLifecycleOperation({
        operationType: 'artifact_gc',
        operationId,
        status: 'failed',
        details: {
          trashPath,
          error: error instanceof Error ? error.message : String(error)
        }
      }).catch(() => undefined)
      throw error
    }
  })
}

export async function verifyReferencedArtifacts(): Promise<{
  checked: number
  bytes: number
  failures: Array<{ sha256: string; error: string }>
}> {
  const referenced = await listReferencedHashes()
  const declared = await query<{ sha256: string }>('SELECT sha256 FROM content_artifacts')
  for (const row of declared) referenced.add(row.sha256)
  let bytes = 0
  const failures: Array<{ sha256: string; error: string }> = []
  for (const sha256 of [...referenced].sort()) {
    let handle: Awaited<ReturnType<typeof open>> | undefined
    try {
      handle = await open(workspaceArtifactPath(sha256), constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
      const hash = createHash('sha256')
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        const buffer = chunk as Buffer
        bytes += buffer.length
        hash.update(buffer)
      }
      if (hash.digest('hex') !== sha256) throw new Error('SHA-256 mismatch')
    } catch (error) {
      failures.push({ sha256, error: error instanceof Error ? error.message : String(error) })
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }
  return { checked: referenced.size, bytes, failures }
}

export async function purgeArtifactTrash(input: {
  offlineConfirmed: boolean
  olderThanHours?: number
}): Promise<{ purgedDirectories: number; purgedBytes: number }> {
  if (input.offlineConfirmed !== true) {
    throw new Error('Artifact trash purge requires offlineConfirmed=true')
  }
  const olderThanHours = input.olderThanHours ?? 24
  if (!Number.isInteger(olderThanHours) || olderThanHours < 1 || olderThanHours > 24 * 365) {
    throw new Error('Artifact trash retention must be between 1 hour and 365 days')
  }
  return withNamedDatabaseLock(GC_LOCK, 0, async () => {
    const root = getWorkspaceArtifactRoot()
    const trashRoot = join(root, '.trash')
    assertWithinRoot(trashRoot, root)
    const entries = await readdir(trashRoot, { withFileTypes: true, encoding: 'utf8' }).catch(
      (error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [] as Dirent[]
        throw error
      }
    )
    const cutoff = Date.now() - olderThanHours * 3_600_000
    let purgedDirectories = 0
    let purgedBytes = 0
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue
      const directory = join(trashRoot, entry.name)
      assertWithinRoot(directory, root)
      const info = await lstat(directory)
      if (!info.isDirectory() || info.isSymbolicLink() || info.mtimeMs >= cutoff) continue
      const files = await readdir(directory, { withFileTypes: true, encoding: 'utf8' })
      if (
        files.some(
          file => !file.isFile() || file.isSymbolicLink() || !SHA256_HEX.test(file.name)
        )
      ) {
        throw new Error(`Artifact trash directory ${entry.name} contains an unexpected entry`)
      }
      for (const file of files) purgedBytes += (await lstat(join(directory, file.name))).size
      await rm(directory, { recursive: true, force: false })
      purgedDirectories++
    }
    await recordLifecycleOperation({
      operationType: 'artifact_trash_purge',
      status: 'completed',
      details: { olderThanHours, purgedDirectories, purgedBytes }
    })
    return { purgedDirectories, purgedBytes }
  })
}
