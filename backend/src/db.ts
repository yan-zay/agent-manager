import mysql, { Pool, PoolConnection } from 'mysql2/promise'
import { AppConfig } from './config'
import { logRuntimeWarning } from './services/observability/runtime-log.js'

let pool: Pool
let poolAcquireTimeoutMs = 5_000
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DbParams = any[]

export interface DbClient {
  query<T = unknown>(sql: string, params?: DbParams): Promise<T[]>
  queryOne<T = unknown>(sql: string, params?: DbParams): Promise<T | null>
  execute(
    sql: string,
    params?: DbParams
  ): Promise<{ affectedRows: number; insertId: string | number }>
}

export function initDb(config: AppConfig['mysql']): Pool {
  poolAcquireTimeoutMs = config.acquireTimeoutMs
  pool = mysql.createPool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    waitForConnections: true,
    connectionLimit: config.connectionLimit,
    queueLimit: config.queueLimit,
    charset: 'utf8mb4',
    timezone: '+00:00',
    supportBigNumbers: true,
    bigNumberStrings: true,
  })
  return pool
}

export async function acquireWithDeadline<T extends { release(): void }>(
  pending: Promise<T>,
  timeoutMs: number
): Promise<T> {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error('Database acquisition timeout must be a positive integer')
  }
  let timer: NodeJS.Timeout | undefined
  let timedOut = false
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      reject(new DbPoolSaturatedError())
    }, timeoutMs)
  })
  try {
    const connection = await Promise.race([pending, deadline])
    if (timer) clearTimeout(timer)
    return connection
  } catch (error) {
    if (timer) clearTimeout(timer)
    if (timedOut) {
      // mysql2 cannot cancel a queued acquisition. Release it as soon as it is eventually
      // granted so a timed-out request never leaks a scarce pool connection.
      void pending.then(connection => connection.release()).catch(() => undefined)
      throw error
    }
    throw new DbPoolSaturatedError(
      error instanceof Error ? `Database connection unavailable: ${error.message}` : undefined
    )
  }
}

async function acquireConnection(): Promise<PoolConnection> {
  return acquireWithDeadline(getPool().getConnection(), poolAcquireTimeoutMs)
}

export function getPool(): Pool {
  if (!pool) {
    throw new Error('Database pool not initialized. Call initDb() first.')
  }
  return pool
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end()
    console.log('[DB] Connection pool closed')
  }
}

export async function query<T = unknown>(sql: string, params?: DbParams): Promise<T[]> {
  const connection = await acquireConnection()
  try {
    // Use query() (text protocol) for SELECT to avoid Incorrect arguments errors with
    // LIMIT/OFFSET on certain MySQL versions.
    const [rows] = await connection.query(sql, params)
    return rows as T[]
  } finally {
    connection.release()
  }
}

export async function queryOne<T = unknown>(sql: string, params?: DbParams): Promise<T | null> {
  const rows = await query<T>(sql, params)
  return rows.length > 0 ? rows[0] : null
}

export async function execute(
  sql: string,
  params?: DbParams
): Promise<{ affectedRows: number; insertId: string | number }> {
  const connection = await acquireConnection()
  try {
    const [result] = await connection.execute(sql, params)
    const r = result as mysql.ResultSetHeader
    return { affectedRows: r.affectedRows, insertId: String(r.insertId) }
  } finally {
    connection.release()
  }
}

function createClient(connection: PoolConnection): DbClient {
  return {
    async query<T = unknown>(sql: string, params?: DbParams): Promise<T[]> {
      const [rows] = await connection.query(sql, params)
      return rows as T[]
    },
    async queryOne<T = unknown>(sql: string, params?: DbParams): Promise<T | null> {
      const rows = await this.query<T>(sql, params)
      return rows.length > 0 ? rows[0] : null
    },
    async execute(
      sql: string,
      params?: DbParams
    ): Promise<{ affectedRows: number; insertId: string | number }> {
      const [result] = await connection.execute(sql, params)
      const r = result as mysql.ResultSetHeader
      return { affectedRows: r.affectedRows, insertId: String(r.insertId) }
    },
  }
}

export async function withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
  const connection = await acquireConnection()

  try {
    await connection.beginTransaction()
    const result = await fn(createClient(connection))
    await connection.commit()
    return result
  } catch (err) {
    await connection.rollback()
    throw err
  } finally {
    connection.release()
  }
}

export class DbPoolSaturatedError extends Error {
  readonly statusCode = 503

  constructor(message = 'Database connection capacity is exhausted; retry later') {
    super(message)
    this.name = 'DbPoolSaturatedError'
  }
}

export function isDbInitialized(): boolean {
  return Boolean(pool)
}

/**
 * Hold a MySQL advisory lock on one dedicated connection while `fn` runs. The work inside `fn`
 * may use the pool; the dedicated connection remains alive solely to own the server-wide lock.
 */
export async function withNamedDatabaseLock<T>(
  lockName: string,
  timeoutSeconds: number,
  fn: () => Promise<T>
): Promise<T> {
  if (!lockName || Buffer.byteLength(lockName, 'utf8') > 64) {
    throw new Error('Database lock name must contain between 1 and 64 bytes')
  }
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 0 || timeoutSeconds > 300) {
    throw new Error('Database lock timeout must be an integer between 0 and 300 seconds')
  }

  const connection = await acquireConnection()
  let acquired = false
  try {
    const [rows] = await connection.query<mysql.RowDataPacket[]>(
      'SELECT GET_LOCK(?, ?) AS acquired',
      [lockName, timeoutSeconds]
    )
    acquired = Number(rows[0]?.acquired) === 1
    if (!acquired) throw new Error(`Could not acquire database lock: ${lockName}`)
    return await fn()
  } finally {
    if (acquired) {
      try {
        await connection.query('SELECT RELEASE_LOCK(?)', [lockName])
      } catch (error) {
        logRuntimeWarning({
          eventType: 'database.advisory_lock_release_failed',
          phase: 'database',
          error,
          attributes: { operation: 'release_advisory_lock' }
        })
      }
    }
    connection.release()
  }
}
