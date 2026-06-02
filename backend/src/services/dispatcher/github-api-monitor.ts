// GitHub API monitor — 记录 API 调用统计和 rate limit

export interface GitHubRateLimit {
  limit: number;
  remaining: number;
  reset: number; // Unix timestamp in seconds
  used: number;
}

export interface GitHubApiStats {
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  errorsByStatus: Record<number, number>;
  lastError: { status: number; message: string; at: string } | null;
  rateLimit: GitHubRateLimit | null;
  lastCallAt: string | null;
}

// Module state
const stats: GitHubApiStats = {
  totalCalls: 0,
  successCalls: 0,
  errorCalls: 0,
  errorsByStatus: {},
  lastError: null,
  rateLimit: null,
  lastCallAt: null,
};

/**
 * 记录 GitHub API 调用结果
 */
export function recordGitHubApiCall(
  status: number,
  rateLimit?: GitHubRateLimit,
  error?: string
): void {
  stats.totalCalls++;
  stats.lastCallAt = new Date().toISOString();

  if (rateLimit) {
    stats.rateLimit = { ...rateLimit };
  }

  if (status >= 200 && status < 300) {
    stats.successCalls++;
  } else {
    stats.errorCalls++;
    stats.errorsByStatus[status] = (stats.errorsByStatus[status] || 0) + 1;
    stats.lastError = {
      status,
      message: error || `HTTP ${status}`,
      at: stats.lastCallAt,
    };
  }
}

/**
 * 从 Response 对象解析 rate limit
 */
export function parseRateLimit(response: Response): GitHubRateLimit | null {
  const limit = response.headers.get('x-ratelimit-limit');
  const remaining = response.headers.get('x-ratelimit-remaining');
  const reset = response.headers.get('x-ratelimit-reset');
  const used = response.headers.get('x-ratelimit-used');

  if (limit && remaining && reset && used) {
    return {
      limit: parseInt(limit, 10),
      remaining: parseInt(remaining, 10),
      reset: parseInt(reset, 10),
      used: parseInt(used, 10),
    };
  }
  return null;
}

/**
 * 获取 GitHub API 统计（深拷贝，防止外部污染内部状态）
 */
export function getGitHubApiStats(): GitHubApiStats {
  return {
    ...stats,
    errorsByStatus: { ...stats.errorsByStatus },
    lastError: stats.lastError ? { ...stats.lastError } : null,
    rateLimit: stats.rateLimit ? { ...stats.rateLimit } : null,
  };
}

/**
 * 检查 rate limit 是否接近用尽
 */
export function isRateLimitLow(threshold = 100): boolean {
  if (!stats.rateLimit) return false;
  return stats.rateLimit.remaining < threshold;
}

/**
 * 获取 rate limit 重置时间（秒）
 */
export function getRateLimitResetSeconds(): number | null {
  if (!stats.rateLimit) return null;
  const now = Math.floor(Date.now() / 1000);
  return Math.max(0, stats.rateLimit.reset - now);
}

/**
 * 重置统计（用于测试）
 */
export function resetStats(): void {
  stats.totalCalls = 0;
  stats.successCalls = 0;
  stats.errorCalls = 0;
  stats.errorsByStatus = {};
  stats.lastError = null;
  stats.rateLimit = null;
  stats.lastCallAt = null;
}
