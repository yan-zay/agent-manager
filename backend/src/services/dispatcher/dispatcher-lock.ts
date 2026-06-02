// Dispatcher singleton lock using MySQL GET_LOCK
// GET_LOCK is connection-level: the lock lives as long as the connection is held.
// We acquire a dedicated pool connection and keep it for the lock lifetime.

import { getPool } from '../../db';
import type { PoolConnection } from 'mysql2/promise';
import { emitDispatcherEvent } from './dispatcher-events';

const LOCK_NAME = 'ai_factory_dispatcher';
const LOCK_TIMEOUT_SECONDS = 5; // block up to 5s per attempt
const MAX_ACQUIRE_RETRIES = 3;

export interface LockState {
  held: boolean;
  owner: string | null;
  acquiredAt: string | null;
}

let lockConnection: PoolConnection | null = null;
let currentLock: LockState = { held: false, owner: null, acquiredAt: null };

export async function acquireLock(projectId: string): Promise<boolean> {
  if (currentLock.held && lockConnection) {
    emitDispatcherEvent({
      projectId,
      level: 'warn',
      category: 'lock',
      message: `Lock already held by this process (owner=${currentLock.owner})`,
    });
    return true;
  }

  for (let attempt = 1; attempt <= MAX_ACQUIRE_RETRIES; attempt++) {
    try {
      const conn = await getPool().getConnection();
      const [rows] = await conn.query(
        `SELECT GET_LOCK(?, ?) AS result`,
        [LOCK_NAME, LOCK_TIMEOUT_SECONDS]
      );
      const result = (rows as Array<{ result: number }>)[0]?.result;

      if (result === 1) {
        const owner = `manager-${process.pid}`;
        lockConnection = conn; // hold the connection
        currentLock = { held: true, owner, acquiredAt: new Date().toISOString() };
        emitDispatcherEvent({
          projectId,
          level: 'info',
          category: 'lock',
          message: `Dispatcher lock acquired (owner=${owner}, attempt=${attempt})`,
        });
        return true;
      }

      // Lock not acquired — release the connection
      conn.release();

      if (attempt < MAX_ACQUIRE_RETRIES) {
        emitDispatcherEvent({
          projectId,
          level: 'warn',
          category: 'lock',
          message: `Lock acquisition attempt ${attempt}/${MAX_ACQUIRE_RETRIES} failed, retrying...`,
        });
        await new Promise(r => setTimeout(r, 1000 * attempt));
      }
    } catch (err) {
      emitDispatcherEvent({
        projectId,
        level: 'error',
        category: 'lock',
        message: `Lock acquisition error (attempt ${attempt}): ${err instanceof Error ? err.message : String(err)}`,
      });
      if (attempt < MAX_ACQUIRE_RETRIES) {
        await new Promise(r => setTimeout(r, 1000 * attempt));
      }
    }
  }

  emitDispatcherEvent({
    projectId,
    level: 'error',
    category: 'lock',
    message: `Failed to acquire dispatcher lock after ${MAX_ACQUIRE_RETRIES} attempts`,
  });
  return false;
}

export async function releaseLock(projectId: string): Promise<void> {
  if (!currentLock.held || !lockConnection) {
    currentLock = { held: false, owner: null, acquiredAt: null };
    return;
  }

  let releaseSucceeded = false;
  try {
    await lockConnection.query(`SELECT RELEASE_LOCK(?)`, [LOCK_NAME]);
    releaseSucceeded = true;
    emitDispatcherEvent({
      projectId,
      level: 'info',
      category: 'lock',
      message: `Dispatcher lock released (owner=${currentLock.owner})`,
    });
  } catch (err) {
    emitDispatcherEvent({
      projectId,
      level: 'error',
      category: 'lock',
      message: `Lock release error: ${err instanceof Error ? err.message : String(err)}`,
    });
  } finally {
    if (releaseSucceeded) {
      // Normal path: return connection to pool
      try { lockConnection.release(); } catch { /* ignore */ }
    } else {
      // RELEASE_LOCK failed: destroy connection to force MySQL to release the lock
      try { lockConnection.destroy(); } catch { /* ignore */ }
    }
    lockConnection = null;
    currentLock = { held: false, owner: null, acquiredAt: null };
  }
}

export function getLockState(): LockState {
  return { ...currentLock };
}

export async function checkLockInDb(): Promise<{ held: boolean; owner: string | null }> {
  try {
    const pool = getPool();
    const [rows] = await pool.query(
      `SELECT IS_USED_LOCK(?) AS lock_owner`,
      [LOCK_NAME]
    );
    const owner = (rows as Array<{ lock_owner: string | null }>)[0]?.lock_owner;
    if (owner) {
      return { held: true, owner: `pid-${owner}` };
    }
    return { held: false, owner: null };
  } catch {
    return { held: currentLock.held, owner: currentLock.owner };
  }
}
