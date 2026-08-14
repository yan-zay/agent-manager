import {
  writeStructuredLog,
  type StructuredLogEntry,
  type StructuredLogInput,
  type StructuredLogSink
} from './structured-logger.js'

export type RuntimeLogInput = Omit<StructuredLogInput, 'level'>

/**
 * Production error logging boundary. Callers may pass the original Error so it remains useful as
 * a stable fingerprint, but neither its message nor any free-form attributes are emitted.
 */
export function logRuntimeError(
  input: RuntimeLogInput,
  sink?: StructuredLogSink
): StructuredLogEntry {
  return writeStructuredLog({ ...input, level: 'error' }, sink)
}

/** Same boundary for best-effort cleanup/recovery failures that do not fail the operation. */
export function logRuntimeWarning(
  input: RuntimeLogInput,
  sink?: StructuredLogSink
): StructuredLogEntry {
  return writeStructuredLog({ ...input, level: 'warn' }, sink)
}
