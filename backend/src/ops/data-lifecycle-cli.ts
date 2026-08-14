import { closeDb, initDb } from '../db.js'
import { parseBoundedInteger, parsePort } from '../config.js'
import {
  createDataBackup,
  restoreDataBackup,
  runRestoreDrill,
  verifyDataBackup
} from '../services/data-backup-service.js'
import {
  planArtifactGc,
  purgeArtifactTrash,
  runArtifactGc,
  verifyReferencedArtifacts
} from '../services/artifact-retention-service.js'
import {
  migrateLegacyTaskHistoryBatch,
  purgeExpiredTaskHistoryBackups,
  rollbackTaskHistoryMigration
} from '../services/task-history-store.js'
import { logRuntimeError } from '../services/observability/runtime-log.js'

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`)
}

function required(name: string): string {
  const value = option(name)
  if (!value) throw new Error(`--${name} is required`)
  return value
}

function integerOption(name: string, fallback: number): number {
  const value = option(name)
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new Error(`--${name} must be an integer`)
  return parsed
}

function initializeDatabase(): void {
  const requiredEnvironment = (name: string): string => {
    const value = process.env[name]
    if (!value) throw new Error(`${name} is required`)
    return value
  }
  initDb({
    host: requiredEnvironment('AI_FACTORY_MYSQL_HOST'),
    port: parsePort(requiredEnvironment('AI_FACTORY_MYSQL_PORT'), 'AI_FACTORY_MYSQL_PORT'),
    database: requiredEnvironment('AI_FACTORY_MYSQL_DATABASE'),
    user: requiredEnvironment('AI_FACTORY_MYSQL_USER'),
    password: requiredEnvironment('AI_FACTORY_MYSQL_PASSWORD'),
    connectionLimit: parseBoundedInteger(
      process.env.AI_FACTORY_MYSQL_CONNECTION_LIMIT || '5',
      'AI_FACTORY_MYSQL_CONNECTION_LIMIT',
      1,
      100
    ),
    queueLimit: parseBoundedInteger(
      process.env.AI_FACTORY_MYSQL_QUEUE_LIMIT || '20',
      'AI_FACTORY_MYSQL_QUEUE_LIMIT',
      1,
      10_000
    ),
    acquireTimeoutMs: parseBoundedInteger(
      process.env.AI_FACTORY_MYSQL_ACQUIRE_TIMEOUT_MS || '5000',
      'AI_FACTORY_MYSQL_ACQUIRE_TIMEOUT_MS',
      100,
      300_000
    )
  })
}

async function main(): Promise<void> {
  const command = process.argv[2]
  if (!command) throw new Error('A lifecycle command is required')
  if (command === 'verify-backup') {
    console.log(JSON.stringify(await verifyDataBackup(required('source')), null, 2))
    return
  }
  // Restore and drill must remain usable when the source application database is unavailable.
  // Their MySQL work is performed by the native client and lifecycle auditing is best-effort.
  const requiresApplicationDatabase = command !== 'restore' && command !== 'drill'
  if (requiresApplicationDatabase) initializeDatabase()
  try {
    switch (command) {
      case 'migrate-history': {
        const batch = integerOption('batch', 100)
        const rollbackDays = integerOption('rollback-days', 30)
        let total = 0
        while (true) {
          const result = await migrateLegacyTaskHistoryBatch(batch, rollbackDays)
          total += result.migrated
          console.log(JSON.stringify({ ...result, totalMigrated: total }))
          if (result.remaining === 0 || result.migrated === 0 || flag('single-batch')) break
        }
        break
      }
      case 'rollback-history':
        console.log(JSON.stringify({ rolledBack: await rollbackTaskHistoryMigration(required('task')) }))
        break
      case 'purge-history-backups':
        if (!flag('execute')) throw new Error('Purging rollback backups requires --execute')
        console.log(JSON.stringify({ purged: await purgeExpiredTaskHistoryBackups() }))
        break
      case 'gc': {
        const gracePeriodHours = integerOption('grace-hours', 24 * 7)
        console.log(
          JSON.stringify(
            flag('execute')
              ? await runArtifactGc({
                  execute: true,
                  purgeTrash: flag('purge'),
                  offlineConfirmed: flag('offline-confirmed'),
                  gracePeriodHours
                })
              : await planArtifactGc(gracePeriodHours),
            null,
            2
          )
        )
        break
      }
      case 'verify-cas': {
        const result = await verifyReferencedArtifacts()
        console.log(JSON.stringify(result, null, 2))
        if (result.failures.length > 0) process.exitCode = 2
        break
      }
      case 'purge-trash':
        if (!flag('execute') || !flag('offline-confirmed')) {
          throw new Error('Trash purge requires --execute --offline-confirmed')
        }
        console.log(
          JSON.stringify(
            await purgeArtifactTrash({
              offlineConfirmed: true,
              olderThanHours: integerOption('older-hours', 24)
            }),
            null,
            2
          )
        )
        break
      case 'backup':
        console.log(JSON.stringify(await createDataBackup(required('target')), null, 2))
        break
      case 'restore':
        console.log(
          JSON.stringify(
            await restoreDataBackup({
              backupPath: required('source'),
              restoredDatabase: required('database'),
              artifactsPath: required('artifacts')
            }),
            null,
            2
          )
        )
        break
      case 'drill': {
        const result = await runRestoreDrill({
          backupPath: required('source'),
          scratchRoot: required('scratch')
        })
        console.log(JSON.stringify(result, null, 2))
        if (!result.passed) process.exitCode = 3
        break
      }
      default:
        throw new Error(`Unknown lifecycle command: ${command}`)
    }
  } finally {
    if (requiresApplicationDatabase) await closeDb()
  }
}

main().catch(error => {
  logRuntimeError({
    eventType: 'data_lifecycle.command_failed',
    phase: 'data_lifecycle',
    error
  })
  process.exitCode = 1
})
