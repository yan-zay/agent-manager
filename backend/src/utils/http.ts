export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

interface PositiveIntOptions {
  name: string
  defaultValue: number
  max?: number
}

export function parsePositiveInt(value: unknown, options: PositiveIntOptions): number {
  if (
    value === undefined ||
    value === null ||
    value === '' ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return options.defaultValue
  }

  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new HttpError(400, `${options.name} must be a positive integer`)
  }

  return options.max != null ? Math.min(parsed, options.max) : parsed
}

export function parseNonNegativeInt(value: unknown, options: PositiveIntOptions): number {
  if (
    value === undefined ||
    value === null ||
    value === '' ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return options.defaultValue
  }

  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new HttpError(400, `${options.name} must be a non-negative integer`)
  }

  return options.max != null ? Math.min(parsed, options.max) : parsed
}

export function getErrorStatus(err: unknown): number {
  if (err instanceof HttpError) return err.statusCode
  if (
    typeof err === 'object' &&
    err !== null &&
    'statusCode' in err &&
    Number.isInteger((err as { statusCode: unknown }).statusCode)
  ) {
    return Number((err as { statusCode: unknown }).statusCode)
  }
  return 500
}

export function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * 获取安全的错误消息（不泄露内部细节）
 *
 * 在开发模式下返回详细错误信息，在生产模式下返回通用回退消息
 */
export function getSafeErrorMessage(err: unknown, fallback: string): string {
  if (process.env.NODE_ENV === 'development') {
    return err instanceof Error ? err.message : String(err)
  }
  return fallback
}
