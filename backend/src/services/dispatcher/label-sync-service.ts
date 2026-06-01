// Label sync — push MySQL workflow_state to GitHub state:* labels

import { query } from '../../db';
import { emitDispatcherEvent } from './dispatcher-events';
import { getGithubToken, githubFetch, workflowStateToLabel } from './github-helpers';
import type { CycleAction } from './dispatcher-types';

interface LabelSyncIssue {
  id: number;
  github_issue_number: number;
  workflow_state: string;
  github_labels_json: string | null;
}

export async function syncLabelsToGitHub(params: {
  projectId: string;
  repo: string;
  runId?: string;
  dryRun: boolean;
}): Promise<{ synced: number; actions: CycleAction[] }> {
  const { projectId, repo, runId, dryRun } = params;
  const actions: CycleAction[] = [];
  const token = getGithubToken();

  if (!token) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'warn',
      category: 'label-sync',
      message: 'GH_TOKEN not set — skipping label sync',
    });
    return { synced: 0, actions };
  }

  let rows: LabelSyncIssue[];
  try {
    rows = await query<LabelSyncIssue>(
      `SELECT id, github_issue_number, workflow_state, github_labels_json
       FROM issues WHERE project_id = ? AND github_state = 'open'`,
      [projectId]
    );
  } catch (err) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'error',
      category: 'label-sync',
      message: `Failed to query issues for label sync: ${err instanceof Error ? err.message : String(err)}`,
    });
    return { synced: 0, actions };
  }

  let synced = 0;

  for (const issue of rows) {
    const expectedLabel = workflowStateToLabel(issue.workflow_state);

    let currentLabels: string[] = [];
    try {
      const parsed = issue.github_labels_json ? JSON.parse(issue.github_labels_json) : [];
      currentLabels = parsed.map((l: { name: string } | string) =>
        typeof l === 'string' ? l : l.name
      );
    } catch { /* ignore */ }

    const currentStateLabels = currentLabels.filter(l => l.startsWith('state:'));
    if (currentStateLabels.length === 1 && currentStateLabels[0] === expectedLabel) {
      continue;
    }

    if (dryRun) {
      actions.push({
        category: 'label-sync',
        action: 'sync-label',
        issueId: issue.id,
        issueNumber: issue.github_issue_number,
        detail: `Would sync label ${expectedLabel} to issue #${issue.github_issue_number}`,
      });
      synced++;
      continue;
    }

    try {
      // Remove old state: labels (best-effort, continue on failure)
      for (const lbl of currentStateLabels) {
        if (lbl !== expectedLabel) {
          try {
            const delResp = await githubFetch(
              `https://api.github.com/repos/${repo}/issues/${issue.github_issue_number}/labels/${encodeURIComponent(lbl)}`,
              token,
              { method: 'DELETE' }
            );
            if (!delResp.ok) {
              emitDispatcherEvent({
                runId, projectId,
                level: 'debug',
                category: 'label-sync',
                message: `Failed to remove label ${lbl} from #${issue.github_issue_number}: ${delResp.status}`,
              });
            }
          } catch { /* best-effort */ }
        }
      }

      // Add correct state label
      const addResp = await githubFetch(
        `https://api.github.com/repos/${repo}/issues/${issue.github_issue_number}/labels`,
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ labels: [expectedLabel] }),
        }
      );

      if (!addResp.ok) {
        const respText = await addResp.text().catch(() => '');
        emitDispatcherEvent({
          runId, projectId,
          level: 'warn',
          category: 'label-sync',
          message: `Failed to add label ${expectedLabel} to #${issue.github_issue_number}: ${addResp.status} ${respText.slice(0, 100)}`,
        });
        continue;
      }

      actions.push({
        category: 'label-sync',
        action: 'sync-label',
        issueId: issue.id,
        issueNumber: issue.github_issue_number,
        detail: `Synced label ${expectedLabel} to issue #${issue.github_issue_number}`,
      });
      synced++;
    } catch (err) {
      emitDispatcherEvent({
        runId, projectId,
        level: 'warn',
        category: 'label-sync',
        message: `Label sync failed for issue #${issue.github_issue_number}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  if (synced > 0) {
    emitDispatcherEvent({
      runId, projectId,
      level: 'event',
      category: 'label-sync',
      message: `Synced labels for ${synced} issues`,
    });
  }

  return { synced, actions };
}
