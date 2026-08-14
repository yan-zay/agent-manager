import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { PATHS } from '../utils/paths.js'
import type { WorkspaceArtifactRef } from './workspace-snapshot-service.js'

const SHA256_HEX = /^[a-f0-9]{64}$/

export function getWorkspaceArtifactRoot(): string {
  return process.env.AI_FACTORY_WORKSPACE_ARTIFACTS_DIR || PATHS.workspaceArtifactsDir
}

export interface StoredWorkspaceArtifact extends WorkspaceArtifactRef {
  path: string
}

export class WorkspaceArtifactLimitError extends Error {
  constructor(
    readonly observedBytes: number,
    readonly limitBytes: number
  ) {
    super(`workspace artifact bytes ${observedBytes} exceed hard limit ${limitBytes}`)
    this.name = 'WorkspaceArtifactLimitError'
  }
}

export function workspaceArtifactPath(sha256: string): string {
  if (!SHA256_HEX.test(sha256)) throw new Error('Invalid workspace artifact SHA-256')
  return join(getWorkspaceArtifactRoot(), sha256.slice(0, 2), sha256)
}

export class WorkspaceArtifactWriter {
  private readonly hash = createHash('sha256')
  private readonly chunksForPrefix: Buffer[] = []
  private readonly tempPath: string
  private handle: Awaited<ReturnType<typeof open>> | undefined
  private bytes = 0
  private prefixBytes = 0
  private zeroBytes = 0
  private state: 'idle' | 'active' | 'finishing' | 'failed' | 'finished' | 'aborting' | 'aborted' =
    'idle'

  constructor(
    private readonly mediaType: WorkspaceArtifactRef['mediaType'],
    private readonly maxBytes: number,
    private readonly prefixLimit = 0
  ) {
    this.tempPath = join(getWorkspaceArtifactRoot(), `.capture-${randomUUID()}.tmp`)
  }

  async initialize(): Promise<void> {
    if (this.state !== 'idle') throw new Error('Workspace artifact writer is not idle')
    await mkdir(getWorkspaceArtifactRoot(), { recursive: true, mode: 0o700 })
    this.handle = await open(this.tempPath, 'wx', 0o600)
    this.state = 'active'
  }

  async write(value: Buffer | Uint8Array): Promise<void> {
    if (this.state !== 'active' || !this.handle) {
      throw new Error('Workspace artifact writer is not active')
    }
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value)
    const nextBytes = this.bytes + chunk.length
    if (nextBytes > this.maxBytes) {
      throw new WorkspaceArtifactLimitError(nextBytes, this.maxBytes)
    }
    this.bytes = nextBytes
    this.hash.update(chunk)
    for (const byte of chunk) if (byte === 0) this.zeroBytes++
    if (this.prefixBytes < this.prefixLimit) {
      const prefix = chunk.subarray(0, this.prefixLimit - this.prefixBytes)
      this.chunksForPrefix.push(Buffer.from(prefix))
      this.prefixBytes += prefix.length
    }
    await this.handle.write(chunk)
  }

  async finish(): Promise<StoredWorkspaceArtifact & { prefix: Buffer; zeroBytes: number }> {
    if (this.state !== 'active' || !this.handle) {
      throw new Error('Workspace artifact writer is not active')
    }
    this.state = 'finishing'
    try {
      await this.handle.sync()
      await this.handle.close()
      this.handle = undefined
      const sha256 = this.hash.digest('hex')
      const destination = workspaceArtifactPath(sha256)
      await mkdir(join(getWorkspaceArtifactRoot(), sha256.slice(0, 2)), {
        recursive: true,
        mode: 0o700
      })
      try {
        await rename(this.tempPath, destination)
      } catch (error: unknown) {
        if (!existsSync(destination)) throw error
        await rm(this.tempPath, { force: true })
        const existing = await inspectWorkspaceArtifact(sha256, false)
        if (existing.sizeBytes !== this.bytes) {
          throw new Error(`Content-addressed artifact ${sha256} has an invalid existing size`, {
            cause: error
          })
        }
      }
      const result = {
        sha256,
        sizeBytes: this.bytes,
        mediaType: this.mediaType,
        path: destination,
        prefix: Buffer.concat(this.chunksForPrefix),
        zeroBytes: this.zeroBytes
      }
      this.state = 'finished'
      return result
    } catch (error) {
      // The caller can still abort after sync, close, directory creation, rename, or validation
      // fails. In particular, a closed handle does not prevent removing the temp pathname.
      this.state = 'failed'
      throw error
    }
  }

  async abort(): Promise<void> {
    if (this.state === 'finished' || this.state === 'aborted') return
    if (this.state === 'finishing' || this.state === 'aborting') {
      throw new Error('Workspace artifact writer is already settling')
    }
    this.state = 'aborting'
    const failures: unknown[] = []
    try {
      if (this.handle) {
        try {
          await this.handle.close()
          this.handle = undefined
        } catch (error) {
          failures.push(error)
        }
      }
      try {
        await rm(this.tempPath, { force: true })
      } catch (error) {
        failures.push(error)
      }
      if (failures.length > 0) {
        throw failures.length === 1
          ? failures[0]
          : new AggregateError(failures, 'Workspace artifact cleanup failed', {
              cause: failures[0]
            })
      }
      this.state = 'aborted'
    } catch (error) {
      // Keep cleanup retryable when close or unlink itself fails.
      this.state = 'failed'
      throw error
    }
  }
}

export async function storeWorkspaceArtifactBuffer(
  bytes: Buffer,
  mediaType: WorkspaceArtifactRef['mediaType'],
  maxBytes: number
): Promise<StoredWorkspaceArtifact> {
  const writer = new WorkspaceArtifactWriter(mediaType, maxBytes)
  await writer.initialize()
  try {
    await writer.write(bytes)
    return await writer.finish()
  } catch (error) {
    await writer.abort()
    throw error
  }
}

export async function storeWorkspaceArtifactFile(
  file: string,
  mediaType: WorkspaceArtifactRef['mediaType'],
  maxBytes: number,
  prefixLimit = 0
): Promise<StoredWorkspaceArtifact & { prefix: Buffer; zeroBytes: number }> {
  const writer = new WorkspaceArtifactWriter(mediaType, maxBytes, prefixLimit)
  await writer.initialize()
  let source: Awaited<ReturnType<typeof open>> | undefined
  try {
    // On POSIX O_NOFOLLOW rejects a last-component symlink. Reading from the opened descriptor
    // also prevents a later pathname replacement from switching the bytes underneath capture.
    source = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    const before = await source.stat()
    if (!before.isFile()) throw new Error('workspace artifact source is not a regular file')
    for await (const chunk of source.createReadStream({ autoClose: false })) {
      await writer.write(chunk as Buffer)
    }
    const after = await source.stat()
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs
    ) {
      throw new Error('workspace artifact source changed while being captured')
    }
    return await writer.finish()
  } catch (error) {
    await writer.abort()
    throw error
  } finally {
    await source?.close().catch(() => undefined)
  }
}

export async function readWorkspaceArtifact(sha256: string): Promise<Buffer> {
  const inspected = await inspectWorkspaceArtifact(sha256, true)
  return inspected.bytes || Buffer.alloc(0)
}

async function inspectWorkspaceArtifact(
  sha256: string,
  collectBytes: boolean
): Promise<{ sizeBytes: number; bytes?: Buffer }> {
  const expectedPath = workspaceArtifactPath(sha256)
  let source: Awaited<ReturnType<typeof open>> | undefined
  const chunks: Buffer[] = []
  const hash = createHash('sha256')
  let sizeBytes = 0
  try {
    source = await open(expectedPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    const before = await source.stat()
    if (!before.isFile()) throw new Error(`Workspace artifact ${sha256} is not a regular file`)
    for await (const chunk of source.createReadStream({ autoClose: false })) {
      const bytes = chunk as Buffer
      if (collectBytes) chunks.push(bytes)
      sizeBytes += bytes.length
      hash.update(bytes)
    }
    const after = await source.stat()
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs
    ) {
      throw new Error(`Workspace artifact ${sha256} changed while being read`)
    }
  } finally {
    await source?.close().catch(() => undefined)
  }
  if (hash.digest('hex') !== sha256) {
    throw new Error(`Workspace artifact ${sha256} failed content-address verification`)
  }
  return { sizeBytes, ...(collectBytes ? { bytes: Buffer.concat(chunks) } : {}) }
}
