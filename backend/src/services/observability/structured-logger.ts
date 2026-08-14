import { createHash } from 'node:crypto'
import { getCurrentRequestId } from '../../security/request-context.js'

export type StructuredLogLevel = 'info' | 'warn' | 'error'

export interface CorrelationIds {
  requestId?: string
  taskId?: string
  runId?: string
  invocationId?: string
}

export interface StructuredLogInput extends CorrelationIds {
  level?: StructuredLogLevel
  eventType: string
  provider?: string
  model?: string
  phase?: string
  outcome?: string
  durationMs?: number
  error?: unknown
  errorCode?: string
  attributes?: Record<string, unknown>
}

export interface StructuredLogEntry extends CorrelationIds {
  schemaVersion: 1
  timestamp: string
  level: StructuredLogLevel
  eventType: string
  provider?: string
  model?: string
  phase?: string
  outcome?: string
  durationMs?: number
  errorType?: string
  errorCode?: string
  errorSha256?: string
  attributes: Record<string, string | number | boolean | null>
}

const SENSITIVE_KEY =
  /(prompt|content|message|secret|token|password|passwd|authorization|cookie|api[-_]?key|credential|private[-_]?key)/i
const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
const ENUM_PATTERN = /^[A-Za-z0-9._:/ -]{1,255}$/
const SENSITIVE_VALUE =
  /(?:\bBearer\s+|\bsk-[A-Za-z0-9_-]{6,}|(?:password|token|secret|api[-_]?key)=)/i

function normalizeId(value: string | undefined): string | undefined {
  const candidate = value?.trim()
  return candidate &&
    ID_PATTERN.test(candidate) &&
    !SENSITIVE_VALUE.test(candidate)
    ? candidate
    : undefined
}

function normalizeLabel(value: string | undefined): string | undefined {
  const candidate = value?.trim()
  return candidate &&
    ENUM_PATTERN.test(candidate) &&
    !SENSITIVE_VALUE.test(candidate)
    ? candidate
    : undefined
}

function safeAttributes(
  value: Record<string, unknown> | undefined
): Record<string, string | number | boolean | null> {
  if (!value) return {}
  const result: Record<string, string | number | boolean | null> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key) || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key))
      continue
    if (entry === null || typeof entry === 'boolean') result[key] = entry
    else if (typeof entry === 'number' && Number.isFinite(entry))
      result[key] = entry
    else if (
      typeof entry === 'string' &&
      ENUM_PATTERN.test(entry) &&
      !SENSITIVE_VALUE.test(entry)
    ) {
      result[key] = entry
    }
  }
  return result
}

function errorFingerprint(error: unknown): {
  errorType?: string
  errorSha256?: string
} {
  if (error === undefined || error === null) return {}
  const errorType = error instanceof Error ? error.name : typeof error
  const raw = error instanceof Error ? error.message : String(error)
  return {
    errorType: normalizeLabel(errorType),
    errorSha256: createHash('sha256').update(raw, 'utf8').digest('hex')
  }
}

/**
 * Builds the only supported structured log shape. Free-form text is hashed and sensitive keys are
 * dropped, so prompts, model output, credentials and HTTP secrets can never enter this channel.
 */
export function buildStructuredLog(
  input: StructuredLogInput,
  now = new Date()
): StructuredLogEntry {
  const requestId =
    normalizeId(input.requestId) ?? normalizeId(getCurrentRequestId())
  return {
    schemaVersion: 1,
    timestamp: now.toISOString(),
    level: input.level ?? 'info',
    eventType: normalizeLabel(input.eventType) ?? 'invalid_event_type',
    ...(requestId ? { requestId } : {}),
    ...(normalizeId(input.taskId) ? { taskId: normalizeId(input.taskId) } : {}),
    ...(normalizeId(input.runId) ? { runId: normalizeId(input.runId) } : {}),
    ...(normalizeId(input.invocationId)
      ? { invocationId: normalizeId(input.invocationId) }
      : {}),
    ...(normalizeLabel(input.provider)
      ? { provider: normalizeLabel(input.provider) }
      : {}),
    ...(normalizeLabel(input.model)
      ? { model: normalizeLabel(input.model) }
      : {}),
    ...(normalizeLabel(input.phase)
      ? { phase: normalizeLabel(input.phase) }
      : {}),
    ...(normalizeLabel(input.outcome)
      ? { outcome: normalizeLabel(input.outcome) }
      : {}),
    ...(Number.isFinite(input.durationMs) && (input.durationMs ?? -1) >= 0
      ? { durationMs: Math.round(input.durationMs as number) }
      : {}),
    ...errorFingerprint(input.error),
    ...(normalizeLabel(input.errorCode)
      ? { errorCode: normalizeLabel(input.errorCode) }
      : {}),
    attributes: safeAttributes(input.attributes)
  }
}

export type StructuredLogSink = (line: string) => void

export function writeStructuredLog(
  input: StructuredLogInput,
  sink?: StructuredLogSink
): StructuredLogEntry {
  const entry = buildStructuredLog(input)
  const output =
    sink ??
    (entry.level === 'error'
      ? console.error
      : entry.level === 'warn'
        ? console.warn
        : console.log)
  output(JSON.stringify(entry))
  return entry
}

export const structuredLoggerInternals = { safeAttributes }
