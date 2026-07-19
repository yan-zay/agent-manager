import { execute, queryOne } from '../db.js'

export type ConfigurableAgentRole = 'A' | 'B' | 'C'

export interface ContentLimitConfig {
  taskFields: {
    requirementChars: number
    descriptionChars: number
    feedbackChars: number
    chatMessageChars: number
    reviewDecisionCommentChars: number
    commitMessageChars: number
  }
  agents: Record<
    ConfigurableAgentRole,
    {
      inputChars: number
      outputChars: number
    }
  >
}

export const CONTENT_LIMIT_CONFIG_KEY = 'content_limits'
export const MIN_CONTENT_LIMIT = 1_000
export const MAX_CONTENT_LIMIT = 20_000_000

export const DEFAULT_CONTENT_LIMITS: ContentLimitConfig = {
  taskFields: {
    requirementChars: 500_000,
    descriptionChars: 500_000,
    feedbackChars: 500_000,
    chatMessageChars: 500_000,
    reviewDecisionCommentChars: 200_000,
    commitMessageChars: 20_000,
  },
  agents: {
    A: { inputChars: 2_000_000, outputChars: 1_000_000 },
    B: { inputChars: 2_000_000, outputChars: 1_000_000 },
    C: { inputChars: 2_000_000, outputChars: 1_000_000 },
  },
}

let currentContentLimits = cloneContentLimits(DEFAULT_CONTENT_LIMITS)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneContentLimits(config: ContentLimitConfig): ContentLimitConfig {
  return {
    taskFields: { ...config.taskFields },
    agents: {
      A: { ...config.agents.A },
      B: { ...config.agents.B },
      C: { ...config.agents.C },
    },
  }
}

function readLimit(container: Record<string, unknown>, key: string, label: string): string | null {
  const value = container[key]
  if (
    !Number.isInteger(value) ||
    Number(value) < MIN_CONTENT_LIMIT ||
    Number(value) > MAX_CONTENT_LIMIT
  ) {
    return `${label} must be an integer between ${MIN_CONTENT_LIMIT} and ${MAX_CONTENT_LIMIT}`
  }
  return null
}

export function getContentLimitValidationError(value: unknown): string | null {
  if (!isRecord(value)) return 'Content limit configuration must be an object'
  if (!isRecord(value.taskFields)) return 'taskFields must be an object'
  if (!isRecord(value.agents)) return 'agents must be an object'

  for (const [key, label] of [
    ['requirementChars', 'taskFields.requirementChars'],
    ['descriptionChars', 'taskFields.descriptionChars'],
    ['feedbackChars', 'taskFields.feedbackChars'],
    ['chatMessageChars', 'taskFields.chatMessageChars'],
    ['reviewDecisionCommentChars', 'taskFields.reviewDecisionCommentChars'],
    ['commitMessageChars', 'taskFields.commitMessageChars'],
  ] as const) {
    const validationError = readLimit(value.taskFields, key, label)
    if (validationError) return validationError
  }

  for (const role of ['A', 'B', 'C'] as const) {
    const roleLimits = value.agents[role]
    if (!isRecord(roleLimits)) return `agents.${role} must be an object`
    for (const key of ['inputChars', 'outputChars'] as const) {
      const validationError = readLimit(roleLimits, key, `agents.${role}.${key}`)
      if (validationError) return validationError
    }
  }

  return null
}

function parseContentLimits(value: unknown): ContentLimitConfig {
  const parsed = typeof value === 'string' ? (JSON.parse(value) as unknown) : value
  const validationError = getContentLimitValidationError(parsed)
  if (validationError) throw new Error(`Stored content_limits is invalid: ${validationError}`)
  return cloneContentLimits(parsed as ContentLimitConfig)
}

export function countCharacters(value: string): number {
  let count = 0
  let index = 0
  while (index < value.length) {
    const codePoint = value.codePointAt(index)
    index += codePoint !== undefined && codePoint > 0xffff ? 2 : 1
    count++
  }
  return count
}

export function getTextLimitError(label: string, value: string, maxChars: number): string | null {
  const actualChars = countCharacters(value)
  return actualChars > maxChars
    ? `${label} must be at most ${maxChars} characters (received ${actualChars})`
    : null
}

export function getContentLimits(): ContentLimitConfig {
  return currentContentLimits
}

export function getContentLimitsSnapshot(): ContentLimitConfig {
  return cloneContentLimits(currentContentLimits)
}

export async function loadContentLimits(): Promise<ContentLimitConfig> {
  const row = await queryOne<{ value: unknown }>('SELECT value FROM settings WHERE `key` = ?', [
    CONTENT_LIMIT_CONFIG_KEY,
  ])
  if (!row) {
    const defaults = cloneContentLimits(DEFAULT_CONTENT_LIMITS)
    await execute('INSERT IGNORE INTO settings (`key`, value) VALUES (?, ?)', [
      CONTENT_LIMIT_CONFIG_KEY,
      JSON.stringify(defaults),
    ])
    currentContentLimits = defaults
    return getContentLimitsSnapshot()
  }

  currentContentLimits = parseContentLimits(row.value)
  console.log('[Settings] Loaded content limits from database')
  return getContentLimitsSnapshot()
}

export async function saveContentLimits(value: unknown): Promise<ContentLimitConfig> {
  const validationError = getContentLimitValidationError(value)
  if (validationError) throw new Error(validationError)
  const next = cloneContentLimits(value as ContentLimitConfig)

  await execute(
    'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
    [CONTENT_LIMIT_CONFIG_KEY, JSON.stringify(next), JSON.stringify(next)]
  )
  currentContentLimits = next
  return getContentLimitsSnapshot()
}
