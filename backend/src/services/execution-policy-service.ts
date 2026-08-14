import type { TaskPathPolicy } from '../types/session.js'

export interface PathPolicyViolation {
  path: string
  reason: 'not_allowed' | 'denied'
  pattern?: string
}

/** Reviewer calls are forbidden until every path violation has been removed. */
export function canInvokeReviewersAfterPathGate(
  violations: readonly PathPolicyViolation[]
): boolean {
  return violations.length === 0
}

export function normalizeWorkspacePath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

function globToRegExp(pattern: string): RegExp {
  const normalized = normalizeWorkspacePath(pattern)
  let source = '^'
  for (let index = 0; index < normalized.length; index++) {
    const char = normalized[index]
    if (char === '*') {
      if (normalized[index + 1] === '*') {
        index++
        if (normalized[index + 1] === '/') {
          index++
          source += '(?:.*/)?'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
      continue
    }
    if (char === '?') {
      source += '[^/]'
      continue
    }
    source += char.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')
  }
  return new RegExp(`${source}$`)
}

export function matchesPathPattern(path: string, pattern: string): boolean {
  return globToRegExp(pattern).test(normalizeWorkspacePath(path))
}

/** deny 始终优先；allow 为空时允许仓库内所有路径。 */
export function getPathPolicyViolations(
  changedPaths: string[],
  policy: TaskPathPolicy
): PathPolicyViolation[] {
  const allow = policy.allow.map(normalizeWorkspacePath)
  const deny = policy.deny.map(normalizeWorkspacePath)
  const paths = [...new Set(changedPaths.map(normalizeWorkspacePath).filter(Boolean))].sort()
  const violations: PathPolicyViolation[] = []

  for (const path of paths) {
    const deniedBy = deny.find(pattern => matchesPathPattern(path, pattern))
    if (deniedBy) {
      violations.push({ path, reason: 'denied', pattern: deniedBy })
      continue
    }
    if (allow.length > 0 && !allow.some(pattern => matchesPathPattern(path, pattern))) {
      violations.push({ path, reason: 'not_allowed' })
    }
  }
  return violations
}
