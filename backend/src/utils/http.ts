export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

interface PositiveIntOptions {
  name: string;
  defaultValue: number;
  max?: number;
}

export function parsePositiveInt(
  value: unknown,
  options: PositiveIntOptions
): number {
  if (value === undefined || value === null || value === '' || (typeof value === 'string' && value.trim() === '')) {
    return options.defaultValue;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new HttpError(400, `${options.name} must be a positive integer`);
  }

  return options.max != null ? Math.min(parsed, options.max) : parsed;
}

export function parseNonNegativeInt(
  value: unknown,
  options: PositiveIntOptions
): number {
  if (value === undefined || value === null || value === '' || (typeof value === 'string' && value.trim() === '')) {
    return options.defaultValue;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new HttpError(400, `${options.name} must be a non-negative integer`);
  }

  return options.max != null ? Math.min(parsed, options.max) : parsed;
}

export function getErrorStatus(err: unknown): number {
  return err instanceof HttpError ? err.statusCode : 500;
}

export function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
