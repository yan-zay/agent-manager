const MAX_SIGNED_BIGINT = 9223372036854775807n

/**
 * MySQL signed BIGINT IDs use one canonical wire representation: positive base-10 digits without
 * leading zeroes. This prevents aliases such as `01` from naming a different HTTP/WebSocket
 * resource while resolving to the same database row as `1`.
 */
export function isCanonicalPositiveBigIntId(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value)) return false
  return BigInt(value) <= MAX_SIGNED_BIGINT
}
