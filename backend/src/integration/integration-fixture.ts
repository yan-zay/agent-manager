import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync
} from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createHash, randomBytes } from 'node:crypto'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const MYSQL_IDENTIFIER_LIMIT = 64
const CONTROLLED_FIXTURE_ROOT = resolve(__dirname, '..', '..', '..', '.tmp-integration')
const INTEGRATION_RUN_ID = safeSegment(
  process.env.AI_FACTORY_INTEGRATION_RUN_ID ||
    `${process.pid}_${randomBytes(3).toString('hex')}`,
  'Integration run ID'
)

function safeSegment(value: string, label: string): string {
  if (!/^[A-Za-z0-9_]+$/.test(value)) {
    throw new Error(`${label} must contain only ASCII letters, digits, or underscores`)
  }
  return value
}

function databaseStem(): string {
  const configured =
    process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE ||
    process.env.AI_FACTORY_MYSQL_DATABASE ||
    ''
  if (!configured) {
    throw new Error(
      'AI_FACTORY_INTEGRATION_MYSQL_DATABASE or AI_FACTORY_MYSQL_DATABASE is required for integration tests'
    )
  }
  const normalized = safeSegment(configured, 'Integration database base').replace(
    /_(?:trusted_kernel|integration)$/,
    ''
  )
  return normalized || 'ai_factory'
}

function buildDatabaseName(suffix: string): string {
  const safeSuffix = safeSegment(suffix, 'Integration database suffix')
  const stem = databaseStem()
  const stemHash = createHash('sha256')
    .update(stem.toLowerCase(), 'utf8')
    .digest('hex')
    .slice(0, 8)
  const collisionSafeSuffix = `${stemHash}_${safeSuffix}`
  const maxStemLength = MYSQL_IDENTIFIER_LIMIT - collisionSafeSuffix.length - 1
  if (maxStemLength < 1) throw new Error('Integration database suffix is too long')
  const truncatedStem = stem.slice(0, maxStemLength).replace(/_+$/, '') || 'a'
  const database = `${truncatedStem}_${collisionSafeSuffix}`
  if (
    database.toLowerCase() ===
    (process.env.AI_FACTORY_MYSQL_DATABASE || '').toLowerCase()
  ) {
    throw new Error('Refusing to reset the configured application database')
  }
  return database
}

/**
 * Returns a per-invocation, per-suite database name that always ends in `_integration`.
 * The base hash, run ID, and suite token remain in the suffix when a long base is truncated.
 */
export function integrationDatabaseName(suite: string): string {
  return integrationDatabaseNameForRun(suite, INTEGRATION_RUN_ID)
}

export function integrationDatabaseNameForRun(
  suite: string,
  runId: string
): string {
  return buildDatabaseName(
    `${safeSegment(suite, 'Integration suite')}_${safeSegment(
      runId,
      'Integration run ID'
    )}_integration`
  )
}

/** The trusted-kernel suite retains its separately guarded `_trusted_kernel` suffix. */
export function trustedKernelDatabaseName(): string {
  return buildDatabaseName(`${INTEGRATION_RUN_ID}_trusted_kernel`)
}

function controlledFixtureRoot(): string {
  mkdirSync(CONTROLLED_FIXTURE_ROOT, { recursive: true })
  return realpathSync.native(CONTROLLED_FIXTURE_ROOT)
}

function assertControlledFixture(path: string): void {
  const root = controlledFixtureRoot()
  const resolvedPath = resolve(path)
  const pathFromRoot = relative(root, resolvedPath)
  if (
    pathFromRoot === '' ||
    pathFromRoot === '..' ||
    pathFromRoot.startsWith(`..${sep}`) ||
    isAbsolute(pathFromRoot)
  ) {
    throw new Error(`Refusing to clean an uncontrolled integration fixture: ${resolvedPath}`)
  }
}

export async function createIntegrationFixture(prefix: string): Promise<string> {
  const safePrefix = safeSegment(prefix, 'Integration fixture prefix')
  return mkdtemp(join(controlledFixtureRoot(), `${safePrefix}-`))
}

export function createIntegrationFixtureSync(prefix: string): string {
  const safePrefix = safeSegment(prefix, 'Integration fixture prefix')
  return mkdtempSync(join(controlledFixtureRoot(), `${safePrefix}-`))
}

export async function removeIntegrationFixture(path: string): Promise<void> {
  assertControlledFixture(path)
  await rm(path, { recursive: true, force: true })
}

export function removeIntegrationFixtureSync(path: string): void {
  assertControlledFixture(path)
  rmSync(path, { recursive: true, force: true })
}
