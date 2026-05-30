import mysql, { Pool } from 'mysql2/promise';
import { AppConfig } from './config';

let pool: Pool;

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
  });
  return pool;
}

export function getPool(): Pool {
  if (!pool) {
    throw new Error('Database pool not initialized. Call initDb() first.');
  }
  return pool;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function query<T = unknown>(
  sql: string,
  params?: any[]
): Promise<T[]> {
  // Use pool.query() (text protocol) for SELECT to avoid
  // "Incorrect arguments to mysqld_stmt_execute" with LIMIT/OFFSET
  // on certain MySQL versions.
  const [rows] = await getPool().query(sql, params);
  return rows as T[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function queryOne<T = unknown>(
  sql: string,
  params?: any[]
): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function execute(
  sql: string,
  params?: any[]
): Promise<{ affectedRows: number; insertId: number }> {
  const [result] = await getPool().execute(sql, params);
  const r = result as mysql.ResultSetHeader;
  return { affectedRows: r.affectedRows, insertId: r.insertId };
}
