import { execute } from '../../db.js'
import {
  buildStructuredLog,
  writeStructuredLog,
  type StructuredLogEntry,
  type StructuredLogInput
} from './structured-logger.js'

function nullableBigInt(value: string | undefined): string | null {
  return value && /^\d+$/.test(value) ? value : null
}

/**
 * Emits a secret-safe JSON log immediately and persists the same bounded shape on a best-effort
 * basis. Telemetry failure must never change task behavior.
 */
export async function recordOperationalEvent(
  input: StructuredLogInput
): Promise<StructuredLogEntry> {
  const entry = writeStructuredLog(input)
  try {
    await execute(
      `INSERT INTO observability_events
       (occurred_at, level, event_type, request_id, task_id, run_id, invocation_id,
        provider, model, phase, outcome, duration_ms, error_code, error_sha256, attributes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        new Date(entry.timestamp),
        entry.level,
        entry.eventType,
        entry.requestId ?? null,
        nullableBigInt(entry.taskId),
        nullableBigInt(entry.runId),
        nullableBigInt(entry.invocationId),
        entry.provider ?? null,
        entry.model ?? null,
        entry.phase ?? null,
        entry.outcome ?? null,
        entry.durationMs ?? null,
        entry.errorCode ?? null,
        entry.errorSha256 ?? null,
        JSON.stringify(entry.attributes)
      ]
    )
  } catch (error) {
    // Do not recursively persist an observability storage failure. This record is still safe and
    // useful on stdout, and contains only the error fingerprint rather than database text.
    writeStructuredLog({
      level: 'warn',
      eventType: 'observability.persistence_failed',
      error,
      attributes: { originalEventType: entry.eventType }
    })
  }
  return entry
}

/** Used when a caller needs deterministic serialization without writing. */
export function previewOperationalEvent(
  input: StructuredLogInput
): StructuredLogEntry {
  return buildStructuredLog(input)
}
