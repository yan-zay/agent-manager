import { execute, queryOne } from '../db.js'

export interface IterationConfig {
  /** Base maximum for the plan/review loop. Ultracode/workflow additions are applied separately. */
  maxPlanIterations: number
  /** Base maximum for the implementation/review loop. Ultracode/workflow additions are applied separately. */
  maxExecutionIterations: number
}

export const ITERATION_CONFIG_KEY = 'iteration_config'
export const MIN_PLAN_ITERATIONS = 2
export const MIN_EXECUTION_ITERATIONS = 1
export const MAX_ITERATIONS = 20

export const DEFAULT_ITERATION_CONFIG: IterationConfig = {
  maxPlanIterations: 5,
  maxExecutionIterations: 3
}

let currentIterationConfig = cloneIterationConfig(DEFAULT_ITERATION_CONFIG)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneIterationConfig(config: IterationConfig): IterationConfig {
  return { ...config }
}

function readIteration(
  container: Record<string, unknown>,
  key: keyof IterationConfig,
  minimum: number
): string | null {
  const value = container[key]
  if (!Number.isInteger(value) || Number(value) < minimum || Number(value) > MAX_ITERATIONS) {
    return `${key} must be an integer between ${minimum} and ${MAX_ITERATIONS}`
  }
  return null
}

export function getIterationConfigValidationError(value: unknown): string | null {
  if (!isRecord(value)) return 'Iteration configuration must be an object'

  return (
    readIteration(value, 'maxPlanIterations', MIN_PLAN_ITERATIONS) ||
    readIteration(value, 'maxExecutionIterations', MIN_EXECUTION_ITERATIONS)
  )
}

function parseIterationConfig(value: unknown): IterationConfig {
  const parsed = typeof value === 'string' ? (JSON.parse(value) as unknown) : value
  const validationError = getIterationConfigValidationError(parsed)
  if (validationError)
    throw new Error(`Stored ${ITERATION_CONFIG_KEY} is invalid: ${validationError}`)
  return cloneIterationConfig(parsed as IterationConfig)
}

export function getIterationConfigSnapshot(): IterationConfig {
  return cloneIterationConfig(currentIterationConfig)
}

export async function loadIterationConfig(): Promise<IterationConfig> {
  const row = await queryOne<{ value: unknown }>('SELECT value FROM settings WHERE `key` = ?', [
    ITERATION_CONFIG_KEY
  ])
  if (!row) {
    const defaults = cloneIterationConfig(DEFAULT_ITERATION_CONFIG)
    await execute('INSERT IGNORE INTO settings (`key`, value) VALUES (?, ?)', [
      ITERATION_CONFIG_KEY,
      JSON.stringify(defaults)
    ])
    currentIterationConfig = defaults
    return getIterationConfigSnapshot()
  }

  currentIterationConfig = parseIterationConfig(row.value)
  console.log('[Settings] Loaded iteration config from database')
  return getIterationConfigSnapshot()
}

export async function saveIterationConfig(value: unknown): Promise<IterationConfig> {
  const validationError = getIterationConfigValidationError(value)
  if (validationError) throw new Error(validationError)
  const next = cloneIterationConfig(value as IterationConfig)

  // Persistence is authoritative: do not mutate the in-memory snapshot until this succeeds.
  await execute(
    'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
    [ITERATION_CONFIG_KEY, JSON.stringify(next), JSON.stringify(next)]
  )
  currentIterationConfig = next
  return getIterationConfigSnapshot()
}
