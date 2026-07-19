import mysql, { Pool, PoolConnection } from 'mysql2/promise'
import { AppConfig } from './config'

let pool: Pool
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
  pool = mysql.createPool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0,
    charset: 'utf8mb4',
    timezone: '+00:00',
    supportBigNumbers: true,
    bigNumberStrings: true,
  })
  return pool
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
  // Use pool.query() (text protocol) for SELECT to avoid
  // "Incorrect arguments to mysqld_stmt_execute" with LIMIT/OFFSET
  // on certain MySQL versions.
  const [rows] = await getPool().query(sql, params)
  return rows as T[]
}

export async function queryOne<T = unknown>(sql: string, params?: DbParams): Promise<T | null> {
  const rows = await query<T>(sql, params)
  return rows.length > 0 ? rows[0] : null
}

export async function execute(
  sql: string,
  params?: DbParams
): Promise<{ affectedRows: number; insertId: string | number }> {
  const [result] = await getPool().execute(sql, params)
  const r = result as mysql.ResultSetHeader
  return { affectedRows: r.affectedRows, insertId: String(r.insertId) }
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
  const connection = await getPool().getConnection()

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
