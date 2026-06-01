// GitHub API helper functions — shared across dispatcher sub-services

import { recordGitHubApiCall, parseRateLimit } from './github-api-monitor';

export function getGithubToken(): string | null {
  return process.env.GH_TOKEN || process.env.GITHUB_TOKEN || null;
}

// Redact secrets from payloads
export function redactSecrets(obj: unknown): unknown {
  if (typeof obj === 'string') {
    return obj
      .replace(/(ghp_|gho_|github_pat_)[A-Za-z0-9_]{20,}/g, '[REDACTED]')
      .replace(/(password|token|secret|authorization)\s*[:=]\s*["']?[A-Za-z0-9_\-]{8,}["']?/gi, '$1=[REDACTED]');
  }
  if (Array.isArray(obj)) return obj.map(redactSecrets);
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const lk = k.toLowerCase();
      if (lk.includes('token') || lk.includes('password') || lk.includes('secret') || lk === 'authorization') {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecrets(v);
      }
    }
    return out;
  }
  return obj;
}

const FETCH_TIMEOUT_MS = 15_000;

export async function githubFetch(
  url: string,
  token: string,
  options?: { method?: string; headers?: Record<string, string>; body?: string }
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: options?.method || 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'ai-factory-manager',
        'X-GitHub-Api-Version': '2022-11-28',
        ...options?.headers,
      },
      body: options?.body,
      signal: controller.signal,
    });

    // Record API call statistics (wrapped to prevent monitoring from breaking the response)
    try {
      const rateLimit = parseRateLimit(response);
      const error = response.status >= 400 ? `HTTP ${response.status}` : undefined;
      recordGitHubApiCall(response.status, rateLimit || undefined, error);
    } catch {
      // Monitoring failure should not break the actual API call
    }

    return response;
  } catch (err) {
    // Record network errors (timeout, DNS, connection refused) as status 0
    try {
      recordGitHubApiCall(0, undefined, err instanceof Error ? err.message : String(err));
    } catch {
      // Monitoring failure should not break error propagation
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export async function githubFetchWithRetry(url: string, token: string, maxRetries = 2): Promise<Response> {
  let lastError: Error | undefined;
  let lastResponse: Response | undefined;
  const BACKOFF_MS = 1000;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await githubFetch(url, token);
      // Don't retry on 4xx client errors
      if (resp.status >= 400 && resp.status < 500) return resp;
      // Retry on 5xx with backoff
      if (resp.status >= 500 && attempt < maxRetries) {
        lastResponse = resp;
        await new Promise(r => setTimeout(r, BACKOFF_MS * (attempt + 1)));
        continue;
      }
      // On final attempt with 5xx, throw instead of returning
      if (resp.status >= 500) {
        throw new Error(`GitHub API error: HTTP ${resp.status} after ${maxRetries + 1} attempts`);
      }
      return resp;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < maxRetries) {
        await new Promise(r => setTimeout(r, BACKOFF_MS * (attempt + 1)));
        continue;
      }
    }
  }

  throw lastError || new Error('GitHub API request failed');
}

export function workflowStateToLabel(state: string): string {
  return 'state:' + state.replace(/_/g, '-');
}

export function labelToWorkflowState(label: string): string | null {
  const match = label.match(/^state:(.+)$/);
  return match ? match[1].replace(/-/g, '_') : null;
}
