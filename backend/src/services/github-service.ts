export interface PullRequestStatus {
  ok: boolean;
  merged?: boolean;
  state?: string;
  url?: string;
  error?: string;
}

function getGithubToken(): string | null {
  return process.env.GH_TOKEN || process.env.GITHUB_TOKEN || null;
}

const FETCH_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 1;

export async function getPullRequestStatus(
  repo: string,
  prNumber: number
): Promise<PullRequestStatus> {
  const token = getGithubToken();
  if (!token) {
    return { ok: false, error: 'GH_TOKEN or GITHUB_TOKEN is required to verify PR merge status' };
  }

  let lastError: string | undefined;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${prNumber}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'ai-factory-manager',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        lastError = `GitHub PR lookup failed (${response.status} ${response.statusText})`;
        // Don't retry on client errors (4xx)
        if (response.status >= 400 && response.status < 500) {
          return { ok: false, error: lastError };
        }
        continue;
      }

      const data = await response.json() as {
        merged?: boolean;
        state?: string;
        html_url?: string;
      };

      return {
        ok: true,
        merged: Boolean(data.merged),
        state: data.state,
        url: data.html_url,
      };
    } catch (err) {
      clearTimeout(timeout);
      if (err instanceof Error && err.name === 'AbortError') {
        lastError = 'GitHub API request timed out';
      } else {
        lastError = err instanceof Error ? err.message : String(err);
      }
      // Retry on transient errors
    }
  }

  return { ok: false, error: lastError || 'GitHub API request failed after retries' };
}
