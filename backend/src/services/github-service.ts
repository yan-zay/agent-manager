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

export async function getPullRequestStatus(
  repo: string,
  prNumber: number
): Promise<PullRequestStatus> {
  const token = getGithubToken();
  if (!token) {
    return { ok: false, error: 'GH_TOKEN or GITHUB_TOKEN is required to verify PR merge status' };
  }

  const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${prNumber}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'ai-factory-manager',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });

  if (!response.ok) {
    return {
      ok: false,
      error: `GitHub PR lookup failed (${response.status} ${response.statusText})`,
    };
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
}
