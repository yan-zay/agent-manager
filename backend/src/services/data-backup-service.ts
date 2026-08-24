import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, createWriteStream } from 'node:fs'
import {
  access,
  copyFile,
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { canonicalJson, sha256 } from './task-audit-service.js'
import { workspaceArtifactPath } from './workspace-artifact-store.js'
import { recordLifecycleOperation } from './task-history-store.js'
import { logRuntimeWarning } from './observability/runtime-log.js'
import { buildScrubbedChildEnvironment } from './child-environment-policy.js'

const DATABASE_NAME = /^[A-Za-z0-9_]{1,64}$/
const SHA256_HEX = /^[a-f0-9]{64}$/

export interface BackupManifest {
  format: 'ai-factory-backup-v1'
  snapshotStartedAt: string
  createdAt: string
  sourceDatabase: string
  consistency: 'mysql-single-transaction'
  attestation: {
    status: 'unsigned'
    authenticity: 'not_authenticated'
    integrityClaim: 'internal_self_consistency_only'
  }
  databaseDump: {
    path: 'database.sql'
    sha256: string
    sizeBytes: number
  }
  artifacts: Array<{ sha256: string; sizeBytes: number; path: string }>
  artifactBytes: number
  rootSha256: string
}

export interface BackupResult {
  backupPath: string
  manifest: BackupManifest
  durationMs: number
}

export interface RestoreResult {
  restoredDatabase: string
  artifactsPath: string
  durationMs: number
  manifestRootSha256: string
}

function databaseConfig(): {
  host: string
  port: string
  database: string
  user: string
  password: string
} {
  const values = {
    host: process.env.AI_FACTORY_MYSQL_HOST || '',
    port: process.env.AI_FACTORY_MYSQL_PORT || '',
    database: process.env.AI_FACTORY_MYSQL_DATABASE || '',
    user: process.env.AI_FACTORY_MYSQL_USER || '',
    password: process.env.AI_FACTORY_MYSQL_PASSWORD || ''
  }
  if (!values.host || !values.port || !values.database || !values.user || !values.password) {
    throw new Error('MySQL environment is incomplete')
  }
  if (!DATABASE_NAME.test(values.database)) throw new Error('Invalid source database name')
  return values
}

function assertChild(path: string, root: string): void {
  const rel = relative(resolve(root), resolve(path))
  if (!rel || rel.startsWith('..') || rel.includes(':')) {
    throw new Error(`Backup path escaped staging root: ${path}`)
  }
}

/**
 * MySQL utilities are trusted control-plane maintenance binaries, not repository/Agent children.
 * They receive the one database credential they require without inheriting provider credentials,
 * the manager control token, or unrelated connection strings.
 */
function databaseToolEnvironment(password: string): NodeJS.ProcessEnv {
  if (password.includes('\0')) throw new Error('MySQL password contains an invalid character')
  return {
    ...buildScrubbedChildEnvironment(),
    MYSQL_PWD: password
  }
}

async function runProcess(input: {
  executable: string
  args: string[]
  env: NodeJS.ProcessEnv
  stdoutFile?: string
  stdinFile?: string
}): Promise<void> {
  const output = input.stdoutFile
    ? createWriteStream(input.stdoutFile, { flags: 'wx', mode: 0o600 })
    : undefined
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(input.executable, input.args, {
      shell: false,
      windowsHide: true,
      env: input.env,
      stdio: [input.stdinFile ? 'pipe' : 'ignore', input.stdoutFile ? 'pipe' : 'ignore', 'pipe']
    })
    const errors: Buffer[] = []
    child.stderr?.on('data', chunk => {
      if (Buffer.concat(errors).length < 256 * 1024) errors.push(Buffer.from(chunk))
    })
    if (output && child.stdout) child.stdout.pipe(output)
    if (input.stdinFile && child.stdin) {
      createReadStream(input.stdinFile).pipe(child.stdin)
    }
    child.once('error', reject)
    child.once('close', code => {
      if (code !== 0) {
        reject(new Error(`${basename(input.executable)} exited ${code}: ${Buffer.concat(errors).toString('utf8').trim()}`))
        return
      }
      if (!output || output.closed) resolvePromise()
      else output.once('close', resolvePromise)
    })
    output?.once('error', reject)
  })
}

async function hashFile(path: string): Promise<{ sha256: string; sizeBytes: number }> {
  const hash = createHash('sha256')
  let sizeBytes = 0
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    const pathInfo = await lstat(path)
    if (!pathInfo.isFile() || pathInfo.isSymbolicLink()) {
      throw new Error(`${path} is not a regular non-link file`)
    }
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    const before = await handle.stat()
    if (!before.isFile()) throw new Error(`${path} is not a regular file`)
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      const bytes = chunk as Buffer
      hash.update(bytes)
      sizeBytes += bytes.length
    }
    const after = await handle.stat()
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw new Error(`${path} changed while hashing`)
    }
  } finally {
    await handle?.close().catch(() => undefined)
  }
  return { sha256: hash.digest('hex'), sizeBytes }
}

function manifestRoot(manifest: Omit<BackupManifest, 'rootSha256'>): string {
  return sha256(canonicalJson(manifest))
}

export function verifyBackupManifestShape(value: unknown): BackupManifest {
  if (!value || typeof value !== 'object') throw new Error('Backup manifest must be an object')
  const manifest = value as BackupManifest
  if (
    manifest.format !== 'ai-factory-backup-v1' ||
    manifest.consistency !== 'mysql-single-transaction' ||
    manifest.attestation?.status !== 'unsigned' ||
    manifest.attestation?.authenticity !== 'not_authenticated' ||
    manifest.attestation?.integrityClaim !== 'internal_self_consistency_only' ||
    !DATABASE_NAME.test(manifest.sourceDatabase) ||
    Number.isNaN(new Date(manifest.snapshotStartedAt).getTime()) ||
    Number.isNaN(new Date(manifest.createdAt).getTime()) ||
    new Date(manifest.createdAt).getTime() < new Date(manifest.snapshotStartedAt).getTime() ||
    manifest.databaseDump?.path !== 'database.sql' ||
    !SHA256_HEX.test(manifest.databaseDump?.sha256 || '') ||
    !Number.isSafeInteger(manifest.databaseDump?.sizeBytes) ||
    manifest.databaseDump.sizeBytes < 0 ||
    !Array.isArray(manifest.artifacts) ||
    !SHA256_HEX.test(manifest.rootSha256 || '')
  ) {
    throw new Error('Backup manifest shape is invalid')
  }
  for (const artifact of manifest.artifacts) {
    if (
      !SHA256_HEX.test(artifact.sha256) ||
      !Number.isSafeInteger(artifact.sizeBytes) ||
      artifact.sizeBytes < 0 ||
      artifact.path !== `artifacts/${artifact.sha256.slice(0, 2)}/${artifact.sha256}`
    ) {
      throw new Error(`Backup artifact ${artifact.sha256 || '<unknown>'} metadata is invalid`)
    }
  }
  if (
    !Number.isSafeInteger(manifest.artifactBytes) ||
    manifest.artifactBytes !== manifest.artifacts.reduce((sum, artifact) => sum + artifact.sizeBytes, 0) ||
    new Set(manifest.artifacts.map(artifact => artifact.sha256)).size !== manifest.artifacts.length
  ) {
    throw new Error('Backup artifact ledger is invalid')
  }
  const { rootSha256, ...unsigned } = manifest
  if (manifestRoot(unsigned) !== rootSha256) throw new Error('Backup manifest root hash mismatch')
  return manifest
}

const ARTIFACT_REFERENCE_COLUMNS = new Map([
  ['content_artifacts', 'sha256'],
  ['task_workspace_artifacts', 'sha256'],
  ['task_history_records', 'artifact_sha256'],
  ['task_imported_evidence', 'artifact_sha256']
])

function splitSqlTuple(tuple: string): string[] {
  const values: string[] = []
  let start = 0
  let quoted = false
  let escaped = false
  for (let index = 0; index < tuple.length; index += 1) {
    const character = tuple[index]
    if (escaped) {
      escaped = false
      continue
    }
    if (quoted && character === '\\') {
      escaped = true
      continue
    }
    if (character === "'") {
      quoted = !quoted
      continue
    }
    if (character === ',' && !quoted) {
      values.push(tuple.slice(start, index).trim())
      start = index + 1
    }
  }
  if (quoted || escaped) throw new Error('Database dump contains an unterminated SQL literal')
  values.push(tuple.slice(start).trim())
  return values
}

/**
 * Read artifact references from the completed single-transaction dump itself. `--complete-insert`
 * and `--skip-extended-insert` make every source row self-describing and independently parseable.
 * This deliberately never queries the live database after mysqldump, where concurrent commits
 * would otherwise produce an artifact manifest from a different point in time.
 */
export async function referencedArtifactHashesFromDump(dumpPath: string): Promise<string[]> {
  const hashes = new Set<string>()
  const input = createReadStream(dumpPath, { encoding: 'utf8' })
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      const tableMatch = /^INSERT INTO `([^`]+)`/.exec(line)
      if (!tableMatch) continue
      const hashColumn = ARTIFACT_REFERENCE_COLUMNS.get(tableMatch[1])
      if (!hashColumn) continue
      const insert = /^INSERT INTO `([^`]+)` \(([^)]+)\) VALUES \((.*)\);$/.exec(line)
      if (!insert) {
        throw new Error(
          `Database dump artifact row for ${tableMatch[1]} is not a complete single-row INSERT`
        )
      }
      const columns = insert[2].split(',').map(column => column.trim().replace(/^`|`$/g, ''))
      const values = splitSqlTuple(insert[3])
      if (columns.length !== values.length) {
        throw new Error(`Database dump artifact row for ${tableMatch[1]} has mismatched columns`)
      }
      const value = values[columns.indexOf(hashColumn)]
      if (value === undefined) {
        throw new Error(`Database dump artifact row for ${tableMatch[1]} omits ${hashColumn}`)
      }
      if (value.toUpperCase() === 'NULL' && tableMatch[1] === 'task_history_records') continue
      if (!/^'[a-f0-9]{64}'$/.test(value)) {
        throw new Error(`Database dump contains invalid artifact hash literal in ${tableMatch[1]}`)
      }
      hashes.add(value.slice(1, -1))
    }
  } finally {
    lines.close()
  }
  return [...hashes].sort()
}

export function assertArtifactLedgerMatchesSnapshot(
  snapshotHashes: string[],
  artifacts: BackupManifest['artifacts']
): void {
  const expected = [...new Set(snapshotHashes)].sort()
  const actual = artifacts.map(artifact => artifact.sha256).sort()
  if (
    expected.length !== actual.length ||
    expected.some((hash, index) => hash !== actual[index])
  ) {
    throw new Error('Backup artifact ledger does not match database snapshot references')
  }
}

function isMissingLifecycleTable(error: unknown): boolean {
  return (error as { code?: unknown })?.code === 'ER_NO_SUCH_TABLE'
}

async function tryRecordLifecycleOperation(
  input: Parameters<typeof recordLifecycleOperation>[0]
): Promise<string | undefined> {
  try {
    return await recordLifecycleOperation(input)
  } catch (error) {
    // Disaster restore must remain possible when the source database is absent. The returned
    // manifest and CLI report remain the durable evidence in that case.
    logRuntimeWarning({
      eventType: 'data_lifecycle.operation_audit_unavailable',
      phase: 'data_lifecycle',
      error
    })
    return undefined
  }
}

export async function createDataBackup(targetPath: string): Promise<BackupResult> {
  const started = Date.now()
  const config = databaseConfig()
  const absoluteTarget = resolve(targetPath)
  await access(absoluteTarget).then(
    () => Promise.reject(new Error(`Backup target already exists: ${absoluteTarget}`)),
    () => undefined
  )
  await mkdir(dirname(absoluteTarget), { recursive: true })
  const staging = join(dirname(absoluteTarget), `.${basename(absoluteTarget)}-${randomUUID()}.tmp`)
  const operationId = await recordLifecycleOperation({
    operationType: 'backup',
    status: 'started',
    details: { targetName: basename(absoluteTarget) }
  }).catch(error => {
    if (isMissingLifecycleTable(error)) return undefined
    throw error
  })
  try {
    await mkdir(staging, { recursive: false, mode: 0o700 })
    const dumpPath = join(staging, 'database.sql')
    assertChild(dumpPath, staging)
    const snapshotStartedAt = new Date().toISOString()
    await runProcess({
      executable: process.env.AI_FACTORY_MYSQLDUMP_PATH || 'mysqldump',
      args: [
        '--host', config.host,
        '--port', config.port,
        '--user', config.user,
        '--single-transaction',
        '--quick',
        '--skip-lock-tables',
        '--complete-insert',
        '--skip-extended-insert',
        '--no-tablespaces',
        '--hex-blob',
        '--default-character-set=utf8mb4',
        config.database
      ],
      env: databaseToolEnvironment(config.password),
      stdoutFile: dumpPath
    })
    const databaseDump = await hashFile(dumpPath)
    const hashes = await referencedArtifactHashesFromDump(dumpPath)
    const artifacts: BackupManifest['artifacts'] = []
    for (const hash of hashes) {
      if (!SHA256_HEX.test(hash)) throw new Error(`Invalid referenced artifact hash ${hash}`)
      const source = workspaceArtifactPath(hash)
      const relativePath = `artifacts/${hash.slice(0, 2)}/${hash}`
      const destination = join(staging, ...relativePath.split('/'))
      assertChild(destination, staging)
      const verified = await hashFile(source)
      if (verified.sha256 !== hash) throw new Error(`Referenced artifact ${hash} is corrupt`)
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
      await copyFile(source, destination, constants.COPYFILE_EXCL)
      artifacts.push({ sha256: hash, sizeBytes: verified.sizeBytes, path: relativePath })
    }
    assertArtifactLedgerMatchesSnapshot(hashes, artifacts)
    const unsigned: Omit<BackupManifest, 'rootSha256'> = {
      format: 'ai-factory-backup-v1',
      snapshotStartedAt,
      createdAt: new Date().toISOString(),
      sourceDatabase: config.database,
      consistency: 'mysql-single-transaction',
      attestation: {
        status: 'unsigned',
        authenticity: 'not_authenticated',
        integrityClaim: 'internal_self_consistency_only'
      },
      databaseDump: { path: 'database.sql', ...databaseDump },
      artifacts,
      artifactBytes: artifacts.reduce((sum, artifact) => sum + artifact.sizeBytes, 0)
    }
    const manifest: BackupManifest = { ...unsigned, rootSha256: manifestRoot(unsigned) }
    await writeFile(join(staging, 'manifest.json'), `${canonicalJson(manifest)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600
    })
    await rename(staging, absoluteTarget)
    if (operationId) {
      await recordLifecycleOperation({
        operationType: 'backup',
        operationId,
        status: 'completed',
        manifestSha256: manifest.rootSha256,
        details: {
          durationMs: Date.now() - started,
          artifactCount: artifacts.length,
          artifactBytes: manifest.artifactBytes,
          databaseDumpBytes: databaseDump.sizeBytes
        }
      })
    }
    return { backupPath: absoluteTarget, manifest, durationMs: Date.now() - started }
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    if (operationId) {
      await recordLifecycleOperation({
        operationType: 'backup',
        operationId,
        status: 'failed',
        details: { error: error instanceof Error ? error.message : String(error) }
      }).catch(() => undefined)
    }
    throw error
  }
}

export async function verifyDataBackup(backupPath: string): Promise<BackupManifest> {
  const root = resolve(backupPath)
  const manifest = verifyBackupManifestShape(
    JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')) as unknown
  )
  const dump = await hashFile(join(root, manifest.databaseDump.path))
  if (
    dump.sha256 !== manifest.databaseDump.sha256 ||
    dump.sizeBytes !== manifest.databaseDump.sizeBytes
  ) {
    throw new Error('Database dump failed backup verification')
  }
  const snapshotHashes = await referencedArtifactHashesFromDump(
    join(root, manifest.databaseDump.path)
  )
  assertArtifactLedgerMatchesSnapshot(snapshotHashes, manifest.artifacts)
  for (const artifact of manifest.artifacts) {
    const path = join(root, ...artifact.path.split('/'))
    assertChild(path, root)
    const actual = await hashFile(path)
    if (actual.sha256 !== artifact.sha256 || actual.sizeBytes !== artifact.sizeBytes) {
      throw new Error(`Backup artifact ${artifact.sha256} failed verification`)
    }
  }
  return manifest
}

/** Restore always creates a new staging database and a new artifact directory; it never overwrites. */
export async function restoreDataBackup(input: {
  backupPath: string
  restoredDatabase: string
  artifactsPath: string
}): Promise<RestoreResult> {
  const started = Date.now()
  const config = databaseConfig()
  if (
    !DATABASE_NAME.test(input.restoredDatabase) ||
    !/_restore_[A-Za-z0-9_]+$/.test(input.restoredDatabase) ||
    input.restoredDatabase === config.database
  ) {
    throw new Error('Restore target must be a new database name ending in _restore_<suffix>')
  }
  const artifactsTarget = resolve(input.artifactsPath)
  await access(artifactsTarget).then(
    () => Promise.reject(new Error('Restore artifact target already exists')),
    () => undefined
  )
  const manifest = await verifyDataBackup(input.backupPath)
  const operationId = await tryRecordLifecycleOperation({
    operationType: 'restore',
    status: 'started',
    manifestSha256: manifest.rootSha256,
    details: { restoredDatabase: input.restoredDatabase }
  })
  const mysql = process.env.AI_FACTORY_MYSQL_PATH || 'mysql'
  const commonArgs = ['--host', config.host, '--port', config.port, '--user', config.user]
  const env = databaseToolEnvironment(config.password)
  const stagingArtifacts = `${artifactsTarget}.${randomUUID()}.tmp`
  try {
    await runProcess({
      executable: mysql,
      args: [...commonArgs, '--execute', `CREATE DATABASE \`${input.restoredDatabase}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`],
      env
    })
    await runProcess({
      executable: mysql,
      args: [...commonArgs, input.restoredDatabase],
      env,
      stdinFile: join(resolve(input.backupPath), manifest.databaseDump.path)
    })
    await mkdir(stagingArtifacts, { recursive: false, mode: 0o700 })
    for (const artifact of manifest.artifacts) {
      const source = join(resolve(input.backupPath), ...artifact.path.split('/'))
      const destination = join(stagingArtifacts, artifact.sha256.slice(0, 2), artifact.sha256)
      assertChild(destination, stagingArtifacts)
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
      await copyFile(source, destination, constants.COPYFILE_EXCL)
    }
    await rename(stagingArtifacts, artifactsTarget)
    const result: RestoreResult = {
      restoredDatabase: input.restoredDatabase,
      artifactsPath: artifactsTarget,
      durationMs: Date.now() - started,
      manifestRootSha256: manifest.rootSha256
    }
    if (operationId) {
      await tryRecordLifecycleOperation({
        operationType: 'restore',
        operationId,
        status: 'completed',
        manifestSha256: manifest.rootSha256,
        details: { ...result }
      })
    }
    return result
  } catch (error) {
    await rm(stagingArtifacts, { recursive: true, force: true })
    await runProcess({
      executable: mysql,
      args: [...commonArgs, '--execute', `DROP DATABASE IF EXISTS \`${input.restoredDatabase}\``],
      env
    }).catch(() => undefined)
    if (operationId) {
      await tryRecordLifecycleOperation({
        operationType: 'restore',
        operationId,
        status: 'failed',
        manifestSha256: manifest.rootSha256,
        details: { error: error instanceof Error ? error.message : String(error) }
      })
    }
    throw error
  }
}

export async function runRestoreDrill(input: {
  backupPath: string
  scratchRoot: string
}): Promise<{
  passed: boolean
  rpoHours: number
  rtoMinutes: number
  restoredDatabase: string
  artifactsPath: string
  manifestRootSha256: string
}> {
  const manifest = await verifyDataBackup(input.backupPath)
  const operationId = await tryRecordLifecycleOperation({
    operationType: 'restore_drill',
    status: 'started',
    manifestSha256: manifest.rootSha256,
    details: { scratchRoot: basename(resolve(input.scratchRoot)) }
  })
  const timestamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const suffix = `${timestamp}_${randomUUID().replace(/-/g, '').slice(0, 8)}`
  const source = databaseConfig().database
  const restoreSuffix = `_restore_${suffix}`
  const restoredDatabase = `${source.slice(
    0,
    Math.max(1, 64 - restoreSuffix.length)
  )}${restoreSuffix}`
  const artifactsPath = join(resolve(input.scratchRoot), `artifacts-${suffix}`)
  const rpoHours =
    (Date.now() - new Date(manifest.snapshotStartedAt).getTime()) / 3_600_000
  try {
    const restored = await restoreDataBackup({
      backupPath: input.backupPath,
      restoredDatabase,
      artifactsPath
    })
    const rtoMinutes = restored.durationMs / 60_000
    const result = {
      passed: rpoHours <= 24 && rtoMinutes <= 60,
      rpoHours,
      rtoMinutes,
      restoredDatabase,
      artifactsPath,
      manifestRootSha256: manifest.rootSha256
    }
    if (operationId) {
      await tryRecordLifecycleOperation({
        operationType: 'restore_drill',
        operationId,
        status: 'completed',
        manifestSha256: manifest.rootSha256,
        details: { ...result }
      })
    }
    return result
  } catch (error) {
    if (operationId) {
      await tryRecordLifecycleOperation({
        operationType: 'restore_drill',
        operationId,
        status: 'failed',
        manifestSha256: manifest.rootSha256,
        details: { error: error instanceof Error ? error.message : String(error) }
      })
    }
    throw error
  }
}
