// Dispatcher event bus — ring buffer + DB persistence + Socket.IO broadcast

import { execute, query, queryOne } from '../../db';
import type { DispatcherEvent, DispatcherEventLevel, DispatcherEventCategory } from './dispatcher-types';

const RING_BUFFER_MAX = 2000;
const ringBuffer: DispatcherEvent[] = [];
let eventIdCounter = 0;

// External broadcast callback (set by ws/index.ts via subscribeDispatcher)
let broadcastCallback: ((event: DispatcherEvent) => void) | null = null;

export function setBroadcastCallback(cb: (event: DispatcherEvent) => void): void {
  broadcastCallback = cb;
}

// Redact secrets from payloads
function redactSecrets(obj: unknown): unknown {
  if (typeof obj === 'string') {
    return obj
      .replace(/(ghp_|gho_|github_pat_)[A-Za-z0-9_]{20,}/g, '[REDACTED]')
      .replace(/(password|token|secret|authorization)\s*[:=]\s*["']?[A-Za-z0-9_\-]{8,}["']?/gi, '$1=[REDACTED]');
  }
  if (Array.isArray(obj)) return obj.map(redactSecrets);
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const lk = k.toLowerCase();
      if (lk.includes('token') || lk.includes('password') || lk.includes('secret') || lk === 'authorization') {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecrets(v);
      }
    }
    return out;
  }
  return obj;
}

export function emitDispatcherEvent(params: {
  runId?: string;
  projectId: string;
  level: DispatcherEventLevel;
  category: DispatcherEventCategory;
  message: string;
  payload?: Record<string, unknown>;
}): DispatcherEvent {
  const event: DispatcherEvent = {
    id: ++eventIdCounter,
    runId: params.runId,
    projectId: params.projectId,
    level: params.level,
    category: params.category,
    message: params.message,
    payload: params.payload ? (redactSecrets(params.payload) as Record<string, unknown>) : undefined,
    createdAt: new Date().toISOString(),
  };

  // Ring buffer
  ringBuffer.push(event);
  if (ringBuffer.length > RING_BUFFER_MAX) {
    ringBuffer.splice(0, ringBuffer.length - RING_BUFFER_MAX);
  }

  // Persist to DB (fire-and-forget)
  persistEvent(event).catch(() => { /* ignore DB write failures */ });

  // Broadcast to WebSocket subscribers
  if (broadcastCallback) {
    try { broadcastCallback(event); } catch { /* ignore */ }
  }

  return event;
}

let tableMissingWarned = false;

async function persistEvent(event: DispatcherEvent): Promise<void> {
  try {
    await execute(
      `INSERT INTO dispatcher_events (run_id, project_id, level, category, message, payload_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        event.runId || null,
        event.projectId,
        event.level,
        event.category,
        event.message,
        event.payload ? JSON.stringify(event.payload) : null,
      ]
    );
    tableMissingWarned = false; // reset on success
  } catch (err) {
    // Table may not exist yet — log warning once
    if (!tableMissingWarned) {
      tableMissingWarned = true;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("doesn't exist") || msg.includes('Table') || msg.includes('ER_NO_SUCH_TABLE')) {
        console.warn('[dispatcher-events] dispatcher_events table not found. Run: backend/schema/03-dispatcher-events.sql');
      }
    }
  }
}

export function getRecentEvents(opts: {
  projectId?: string;
  level?: DispatcherEventLevel;
  category?: DispatcherEventCategory;
  limit?: number;
}): DispatcherEvent[] {
  let events = [...ringBuffer];

  if (opts.projectId) {
    events = events.filter(e => e.projectId === opts.projectId);
  }
  if (opts.level) {
    const minLevel = levelToNumber(opts.level);
    events = events.filter(e => levelToNumber(e.level) >= minLevel);
  }
  if (opts.category) {
    events = events.filter(e => e.category === opts.category);
  }

  const limit = Math.min(opts.limit || 100, RING_BUFFER_MAX);
  return events.slice(-limit).reverse();
}

interface DbDispatcherEvent {
  id: number;
  runId: string | null;
  projectId: string;
  level: DispatcherEventLevel;
  category: DispatcherEventCategory;
  message: string;
  payloadJson: string | null;
  createdAt: string;
}

export async function getEventsFromDb(opts: {
  projectId?: string;
  level?: DispatcherEventLevel;
  category?: DispatcherEventCategory;
  limit?: number;
}): Promise<DispatcherEvent[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (opts.projectId) {
    conditions.push('project_id = ?');
    params.push(opts.projectId);
  }
  if (opts.category) {
    conditions.push('category = ?');
    params.push(opts.category);
  }
  if (opts.level) {
    const levels = levelsAbove(opts.level);
    conditions.push(`level IN (${levels.map(() => '?').join(',')})`);
    params.push(...levels);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = Math.min(opts.limit || 100, 500);

  try {
    const rows = await query<DbDispatcherEvent>(
      `SELECT id, run_id AS runId, project_id AS projectId, level, category, message,
              payload_json AS payloadJson, created_at AS createdAt
       FROM dispatcher_events ${where}
       ORDER BY id DESC LIMIT ?`,
      [...params, limit]
    );
    return rows.map(r => ({
      id: r.id,
      runId: r.runId || undefined,
      projectId: r.projectId,
      level: r.level,
      category: r.category,
      message: r.message,
      payload: r.payloadJson ? JSON.parse(r.payloadJson) : undefined,
      createdAt: r.createdAt,
    }));
  } catch {
    return [];
  }
}

/**
 * 获取指定 run 的事件列表（分页）
 */
export async function getEventsByRunId(
  runId: string,
  opts: {
    level?: DispatcherEventLevel;
    category?: DispatcherEventCategory;
    limit?: number;
    offset?: number;
  } = {}
): Promise<{ events: DispatcherEvent[]; total: number }> {
  const conditions: string[] = ['run_id = ?'];
  const params: unknown[] = [runId];

  if (opts.category) {
    conditions.push('category = ?');
    params.push(opts.category);
  }
  if (opts.level) {
    const levels = levelsAbove(opts.level);
    conditions.push(`level IN (${levels.map(() => '?').join(',')})`);
    params.push(...levels);
  }

  const where = `WHERE ${conditions.join(' AND ')}`;
  const limit = Math.min(opts.limit || 50, 200);
  const offset = opts.offset || 0;

  try {
    const countResult = await queryOne<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM dispatcher_events ${where}`,
      params
    );
    const total = countResult?.cnt || 0;

    const rows = await query<DbDispatcherEvent>(
      `SELECT id, run_id AS runId, project_id AS projectId, level, category, message,
              payload_json AS payloadJson, created_at AS createdAt
       FROM dispatcher_events ${where}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const events = rows.map(r => ({
      id: r.id,
      runId: r.runId || undefined,
      projectId: r.projectId,
      level: r.level,
      category: r.category,
      message: r.message,
      payload: r.payloadJson ? JSON.parse(r.payloadJson) : undefined,
      createdAt: r.createdAt,
    }));

    return { events, total };
  } catch {
    return { events: [], total: 0 };
  }
}

export function clearRingBuffer(): void {
  ringBuffer.length = 0;
}

function levelToNumber(level: DispatcherEventLevel): number {
  const map: Record<DispatcherEventLevel, number> = { debug: 0, info: 1, event: 2, warn: 3, error: 4 };
  return map[level] ?? 0;
}

function levelsAbove(minLevel: DispatcherEventLevel): DispatcherEventLevel[] {
  const all: DispatcherEventLevel[] = ['debug', 'info', 'event', 'warn', 'error'];
  const min = levelToNumber(minLevel);
  return all.filter(l => levelToNumber(l) >= min);
}
