import { randomUUID } from 'node:crypto'
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises'
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export const E2E_ARTIFACT_OWNER_MARKER = '.ai-factory-e2e-owner.json'

interface E2eArtifactOwnerMarker {
  version: 1
  database: string
  runId: string
  ownerPid: number
  ownerToken: string
  artifactsDirectoryName: 'artifacts'
}

export interface E2eWorkspaceArtifactsOwnership {
  artifactsDirectory: string
  runDirectory: string
  databaseDirectory: string
  controlledRoot: string
  markerPath: string
  marker: E2eArtifactOwnerMarker
}

function isStrictDescendant(parent: string, candidate: string): boolean {
  const pathFromParent = relative(parent, candidate)
  return (
    pathFromParent !== '' &&
    pathFromParent !== '..' &&
    !pathFromParent.startsWith(`..${sep}`) &&
    !isAbsolute(pathFromParent)
  )
}

function samePathSegment(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

function parseMarker(value: string): E2eArtifactOwnerMarker | null {
  try {
    const marker = JSON.parse(value) as Partial<E2eArtifactOwnerMarker>
    if (
      marker.version !== 1 ||
      typeof marker.database !== 'string' ||
      !/^[A-Za-z0-9_]+_e2e$/.test(marker.database) ||
      typeof marker.runId !== 'string' ||
      !/^[A-Za-z0-9_-]+$/.test(marker.runId) ||
      !Number.isSafeInteger(marker.ownerPid) ||
      Number(marker.ownerPid) <= 0 ||
      typeof marker.ownerToken !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(marker.ownerToken) ||
      marker.artifactsDirectoryName !== 'artifacts'
    ) {
      return null
    }
    return marker as E2eArtifactOwnerMarker
  } catch {
    return null
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

async function readMarker(
  path: string
): Promise<E2eArtifactOwnerMarker | null> {
  try {
    return parseMarker(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

async function cleanupStaleOwnedRuns(
  databaseDirectory: string,
  database: string
): Promise<void> {
  const realDatabaseDirectory = await realpath(databaseDirectory)
  const entries = await readdir(realDatabaseDirectory, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9_-]+$/.test(entry.name)) continue
    const runDirectory = join(realDatabaseDirectory, entry.name)
    const marker = await readMarker(
      join(runDirectory, E2E_ARTIFACT_OWNER_MARKER)
    )
    if (
      !marker ||
      !samePathSegment(marker.database, database) ||
      marker.runId !== entry.name ||
      isProcessAlive(marker.ownerPid)
    ) {
      continue
    }
    const realRunDirectory = await realpath(runDirectory)
    if (!isStrictDescendant(realDatabaseDirectory, realRunDirectory)) continue
    // Only an exact, marker-owned run directory is recursively removed. The database and
    // controlled roots are never recursive-delete targets.
    await rm(realRunDirectory, {
      recursive: true,
      force: false,
      maxRetries: 2,
      retryDelay: 50
    })
  }
}

/**
 * Prepare the E2E-only CAS root without deleting or reusing the application's artifact store.
 * The configured shape is fixed to backend/.tmp-e2e/<database>/<run>/artifacts. A marker makes
 * exact run cleanup recoverable after an ungraceful Windows webServer termination.
 */
export async function prepareE2eWorkspaceArtifactsDirectory(
  backendWorkingDirectory: string,
  database: string,
  configuredDirectory: string
): Promise<E2eWorkspaceArtifactsOwnership> {
  if (!/^[A-Za-z0-9_]+_e2e$/.test(database)) {
    throw new Error(
      'E2E database must end in _e2e and contain only letters, digits, or underscores'
    )
  }
  if (!configuredDirectory.trim()) {
    throw new Error('AI_FACTORY_E2E_WORKSPACE_ARTIFACTS_DIR is required')
  }

  const backendRoot = resolve(backendWorkingDirectory)
  const controlledRoot = resolve(backendRoot, '.tmp-e2e')
  const candidate = resolve(configuredDirectory)
  const candidateFromRoot = relative(controlledRoot, candidate)
  const pathSegments = candidateFromRoot.split(sep)
  if (
    !isStrictDescendant(controlledRoot, candidate) ||
    pathSegments.length !== 3 ||
    !samePathSegment(pathSegments[0], database) ||
    !/^[A-Za-z0-9_-]+$/.test(pathSegments[1]) ||
    pathSegments[2] !== 'artifacts'
  ) {
    throw new Error(
      'E2E workspace artifacts directory must match backend/.tmp-e2e/<database>/<run>/artifacts'
    )
  }
  const runId = pathSegments[1]
  const runDirectory = dirname(candidate)
  const databaseDirectory = dirname(runDirectory)

  await mkdir(controlledRoot, { recursive: true, mode: 0o700 })
  const [realBackendRoot, realControlledRoot] = await Promise.all([
    realpath(backendRoot),
    realpath(controlledRoot)
  ])
  if (!isStrictDescendant(realBackendRoot, realControlledRoot)) {
    throw new Error(
      'backend/.tmp-e2e resolves outside the backend working directory'
    )
  }

  await mkdir(databaseDirectory, { recursive: true, mode: 0o700 })
  const realDatabaseDirectory = await realpath(databaseDirectory)
  if (!isStrictDescendant(realControlledRoot, realDatabaseDirectory)) {
    throw new Error(
      'E2E database fixture directory resolves outside backend/.tmp-e2e'
    )
  }
  await cleanupStaleOwnedRuns(realDatabaseDirectory, database)

  try {
    await mkdir(runDirectory, { recursive: false, mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(
        `E2E run directory already exists and is not safely reusable: ${runId}`,
        { cause: error }
      )
    }
    throw error
  }
  const realRunDirectory = await realpath(runDirectory)
  if (!isStrictDescendant(realDatabaseDirectory, realRunDirectory)) {
    throw new Error(
      'E2E run directory resolves outside its database fixture directory'
    )
  }

  const marker: E2eArtifactOwnerMarker = {
    version: 1,
    database,
    runId,
    ownerPid: process.pid,
    ownerToken: randomUUID(),
    artifactsDirectoryName: 'artifacts'
  }
  const markerPath = join(realRunDirectory, E2E_ARTIFACT_OWNER_MARKER)
  await writeFile(markerPath, JSON.stringify(marker), {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o600
  })
  await mkdir(candidate, { recursive: false, mode: 0o700 })
  const realCandidate = await realpath(candidate)
  if (!isStrictDescendant(realRunDirectory, realCandidate)) {
    throw new Error(
      'E2E workspace artifacts directory resolves outside its owned run directory'
    )
  }

  return {
    artifactsDirectory: realCandidate,
    runDirectory: realRunDirectory,
    databaseDirectory: realDatabaseDirectory,
    controlledRoot: realControlledRoot,
    markerPath,
    marker
  }
}

/** Synchronous because Node's exit event cannot await I/O. Every boundary and marker is rechecked. */
export function cleanupOwnedE2eWorkspaceArtifactsDirectory(
  ownership: E2eWorkspaceArtifactsOwnership
): boolean {
  try {
    const marker = parseMarker(readFileSync(ownership.markerPath, 'utf8'))
    if (
      !marker ||
      marker.ownerPid !== ownership.marker.ownerPid ||
      marker.ownerToken !== ownership.marker.ownerToken ||
      marker.runId !== ownership.marker.runId ||
      !samePathSegment(marker.database, ownership.marker.database)
    ) {
      return false
    }
    const realControlledRoot = realpathSync.native(ownership.controlledRoot)
    const realDatabaseDirectory = realpathSync.native(
      ownership.databaseDirectory
    )
    const realRunDirectory = realpathSync.native(ownership.runDirectory)
    if (
      !isStrictDescendant(realControlledRoot, realDatabaseDirectory) ||
      !isStrictDescendant(realDatabaseDirectory, realRunDirectory) ||
      join(realRunDirectory, E2E_ARTIFACT_OWNER_MARKER) !== ownership.markerPath
    ) {
      return false
    }
    rmSync(realRunDirectory, {
      recursive: true,
      force: false,
      maxRetries: 2,
      retryDelay: 50
    })
    return true
  } catch {
    return false
  }
}

export interface ExitedE2eOwnerCleanupInput {
  backendWorkingDirectory: string
  database: string
  artifactsDirectory: string
  ownerPid: number
  ownerToken: string
}

/**
 * Cleanup entry point for the external E2E runner. It never enumerates processes or directories:
 * the caller supplies the exact run path, PID and unguessable marker token captured while the
 * backend was healthy. Cleanup is rejected until that exact owner PID has exited.
 */
export function cleanupExitedOwnedE2eWorkspaceArtifactsDirectory(
  input: ExitedE2eOwnerCleanupInput
): 'removed' | 'already_absent' {
  if (!/^[A-Za-z0-9_]+_e2e$/.test(input.database)) {
    throw new Error(
      'E2E database must end in _e2e and contain only letters, digits, or underscores'
    )
  }
  if (!Number.isSafeInteger(input.ownerPid) || input.ownerPid <= 0) {
    throw new Error('E2E artifact owner PID must be a positive safe integer')
  }
  if (!/^[a-f0-9-]{36}$/.test(input.ownerToken)) {
    throw new Error('E2E artifact owner token is malformed')
  }
  if (isProcessAlive(input.ownerPid)) {
    throw new Error(`E2E artifact owner PID ${input.ownerPid} is still running`)
  }

  const backendRoot = resolve(input.backendWorkingDirectory)
  const controlledRoot = resolve(backendRoot, '.tmp-e2e')
  const artifactsDirectory = resolve(input.artifactsDirectory)
  const pathSegments = relative(controlledRoot, artifactsDirectory).split(sep)
  if (
    !isStrictDescendant(controlledRoot, artifactsDirectory) ||
    pathSegments.length !== 3 ||
    !samePathSegment(pathSegments[0], input.database) ||
    !/^[A-Za-z0-9_-]+$/.test(pathSegments[1]) ||
    pathSegments[2] !== 'artifacts'
  ) {
    throw new Error(
      'E2E workspace artifacts directory must match backend/.tmp-e2e/<database>/<run>/artifacts'
    )
  }
  const runId = pathSegments[1]
  const runDirectory = dirname(artifactsDirectory)
  if (!existsSync(runDirectory)) return 'already_absent'

  const realBackendRoot = realpathSync.native(backendRoot)
  const realControlledRoot = realpathSync.native(controlledRoot)
  const realDatabaseDirectory = realpathSync.native(dirname(runDirectory))
  const realRunDirectory = realpathSync.native(runDirectory)
  const realArtifactsDirectory = realpathSync.native(artifactsDirectory)
  if (
    !isStrictDescendant(realBackendRoot, realControlledRoot) ||
    !isStrictDescendant(realControlledRoot, realDatabaseDirectory) ||
    !isStrictDescendant(realDatabaseDirectory, realRunDirectory) ||
    !isStrictDescendant(realRunDirectory, realArtifactsDirectory)
  ) {
    throw new Error(
      'E2E artifact cleanup path escaped its controlled run boundary'
    )
  }

  const markerPath = join(realRunDirectory, E2E_ARTIFACT_OWNER_MARKER)
  const marker = parseMarker(readFileSync(markerPath, 'utf8'))
  if (
    !marker ||
    marker.ownerPid !== input.ownerPid ||
    marker.ownerToken !== input.ownerToken ||
    marker.runId !== runId ||
    !samePathSegment(marker.database, input.database)
  ) {
    throw new Error(
      'E2E artifact owner marker does not match the tracked backend process'
    )
  }

  rmSync(realRunDirectory, {
    recursive: true,
    force: false,
    maxRetries: 2,
    retryDelay: 50
  })
  return 'removed'
}
