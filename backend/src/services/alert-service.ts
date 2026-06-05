import { createHash } from 'node:crypto';
import { query, queryOne, execute } from '../db';
import { detectStuckIssues } from './stuck-issue-service';
import { checkWorkerHealth } from './worker-health-service';

export interface Alert {
  id: number;
  project_id: string;
  issue_id: number | null;
  worker_id: string | null;
  severity: 'info' | 'warn' | 'critical';
  category: string;
  source: string;
  fingerprint: string | null;
  status: 'open' | 'acknowledged' | 'resolved' | 'ignored';
  title: string;
  message: string;
  payload_json: unknown;
  created_at: string;
  first_seen_at: string | null;
  last_seen_at: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  acknowledged_by: string | null;
  resolution_note: string | null;
}

export interface CreateAlertParams {
  project_id: string;
  issue_id?: number | null;
  worker_id?: string | null;
  severity: 'info' | 'warn' | 'critical';
  category: string;
  source?: string;
  title: string;
  message: string;
  payload?: unknown;
}

function generateFingerprint(projectId: string, category: string, title: string): string {
  const raw = `${projectId}|${category}|${title}`;
  return createHash('sha256').update(raw).digest('hex').slice(0, 64);
}

export async function createAlert(params: CreateAlertParams): Promise<number> {
  const fingerprint = generateFingerprint(params.project_id, params.category, params.title);
  const source = params.source ?? 'dispatcher';

  // Atomic INSERT ... SELECT ... WHERE NOT EXISTS to avoid TOCTOU race
  const payloadJson = params.payload ? JSON.stringify(params.payload) : null;
  const result = await execute(
    `INSERT INTO workflow_alerts
       (project_id, issue_id, worker_id, severity, category, source, fingerprint,
        title, message, payload_json, first_seen_at, last_seen_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3)
     FROM dual
     WHERE NOT EXISTS (
       SELECT 1 FROM workflow_alerts
       WHERE fingerprint = ? AND status = 'open'
         AND first_seen_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)
       LIMIT 1
     )`,
    [
      params.project_id,
      params.issue_id ?? null,
      params.worker_id ?? null,
      params.severity,
      params.category,
      source,
      fingerprint,
      params.title,
      params.message,
      payloadJson,
      fingerprint,
    ]
  );

  if (result.insertId > 0) {
    return result.insertId;
  }

  // Race loser or existing alert — update last_seen_at on the existing row
  const existing = await queryOne<{ id: number }>(
    `SELECT id FROM workflow_alerts
     WHERE fingerprint = ? AND status = 'open'
       AND first_seen_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)
     LIMIT 1`,
    [fingerprint]
  );

  if (existing) {
    await execute(
      `UPDATE workflow_alerts SET last_seen_at = NOW(3) WHERE id = ?`,
      [existing.id]
    );
    return existing.id;
  }

  // Edge case: fingerprint existed at INSERT time but was resolved between then and now.
  // Retry with a fresh INSERT (the NOT EXISTS guard will now pass).
  const retry = await execute(
    `INSERT INTO workflow_alerts
       (project_id, issue_id, worker_id, severity, category, source, fingerprint,
        title, message, payload_json, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`,
    [
      params.project_id,
      params.issue_id ?? null,
      params.worker_id ?? null,
      params.severity,
      params.category,
      source,
      fingerprint,
      params.title,
      params.message,
      payloadJson,
    ]
  );
  return retry.insertId;
}

export interface ListAlertsParams {
  project_id?: string;
  status?: string;
  severity?: string;
  category?: string;
  source?: string;
  fingerprint?: string;
  limit?: number;
  offset?: number;
}

export async function listAlerts(params: ListAlertsParams): Promise<{ alerts: Alert[]; total: number }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.project_id) {
    conditions.push('project_id = ?');
    values.push(params.project_id);
  }
  if (params.status) {
    conditions.push('status = ?');
    values.push(params.status);
  }
  if (params.severity) {
    conditions.push('severity = ?');
    values.push(params.severity);
  }
  if (params.category) {
    conditions.push('category = ?');
    values.push(params.category);
  }
  if (params.source) {
    conditions.push('source = ?');
    values.push(params.source);
  }
  if (params.fingerprint) {
    conditions.push('fingerprint = ?');
    values.push(params.fingerprint);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = Math.min(params.limit || 50, 200);
  const offset = params.offset || 0;

  const [alerts, countResult] = await Promise.all([
    query<Alert>(
      `SELECT * FROM workflow_alerts ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [...values, limit, offset]
    ),
    queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM workflow_alerts ${where}`,
      values
    ),
  ]);

  return { alerts, total: countResult?.cnt || 0 };
}

export async function resolveAlert(id: number, resolvedBy: string): Promise<boolean> {
  const result = await execute(
    `UPDATE workflow_alerts
     SET status = 'resolved', resolved_at = NOW(3), resolved_by = ?
     WHERE id = ? AND status NOT IN ('resolved', 'ignored')`,
    [resolvedBy, id]
  );
  return result.affectedRows > 0;
}

export async function acknowledgeAlert(id: number, acknowledgedBy: string): Promise<boolean> {
  const result = await execute(
    `UPDATE workflow_alerts
     SET status = 'acknowledged', acknowledged_by = ?
     WHERE id = ? AND status = 'open'`,
    [acknowledgedBy, id]
  );
  return result.affectedRows > 0;
}

export async function ignoreAlert(id: number): Promise<boolean> {
  const result = await execute(
    `UPDATE workflow_alerts
     SET status = 'ignored'
     WHERE id = ? AND status NOT IN ('resolved', 'ignored')`,
    [id]
  );
  return result.affectedRows > 0;
}

export async function recheckAlerts(projectId: string): Promise<number> {

  let created = 0;

  // Re-run stuck issue detection
  try {
    const stuckIssues = await detectStuckIssues(projectId);
    for (const stuck of stuckIssues) {
      const id = await createAlert({
        project_id: projectId,
        issue_id: stuck.issue_id,
        severity: 'warn',
        category: 'stuck-issue',
        source: 'recheck',
        title: `Issue #${stuck.issue_id} stuck in ${stuck.workflow_state}`,
        message: stuck.reason,
        payload: { stuck_duration_minutes: stuck.stuck_duration_minutes },
      });
      created++;
    }
  } catch {
    // Swallow — recheck is best-effort
  }

  // Re-run worker health detection
  try {
    const healthIssues = await checkWorkerHealth(projectId);
    for (const issue of healthIssues) {
      const severity = issue.issue_type === 'process_died' ? 'critical' : 'warn';
      const id = await createAlert({
        project_id: projectId,
        worker_id: issue.worker_id,
        severity,
        category: 'worker-health',
        source: 'recheck',
        title: `${issue.issue_type}: ${issue.worker_id}`,
        message: issue.message,
        payload: issue.details,
      });
      created++;
    }
  } catch {
    // Swallow — recheck is best-effort
  }

  return created;
}

export async function dedupeAlert(
  projectId: string,
  category: string,
  title: string,
  withinMinutes = 30
): Promise<boolean> {
  const existing = await queryOne<{ id: number }>(
    `SELECT id FROM workflow_alerts
     WHERE project_id = ? AND category = ? AND title = ? AND status NOT IN ('resolved', 'ignored')
       AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)
     LIMIT 1`,
    [projectId, category, title, withinMinutes]
  );
  return existing !== null;
}

export async function countOpenAlerts(projectId?: string): Promise<number> {
  if (projectId) {
    const row = await queryOne<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM workflow_alerts WHERE status = 'open' AND project_id = ?`,
      [projectId]
    );
    return row?.cnt || 0;
  }
  const row = await queryOne<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM workflow_alerts WHERE status = 'open'`
  );
  return row?.cnt || 0;
}

export async function getAlertSummary(projectId?: string): Promise<{
  total_open: number;
  by_severity: { info: number; warn: number; critical: number };
  by_status: { open: number; acknowledged: number; resolved: number };
}> {
  const severityQuery = projectId
    ? `SELECT severity, COUNT(*) AS cnt FROM workflow_alerts WHERE project_id = ? AND status = 'open' GROUP BY severity`
    : `SELECT severity, COUNT(*) AS cnt FROM workflow_alerts WHERE status = 'open' GROUP BY severity`;

  const statusQuery = projectId
    ? `SELECT status, COUNT(*) AS cnt FROM workflow_alerts WHERE project_id = ? GROUP BY status`
    : `SELECT status, COUNT(*) AS cnt FROM workflow_alerts GROUP BY status`;

  const [severityRows, statusRows] = await Promise.all([
    query<{ severity: string; cnt: number }>(severityQuery, projectId ? [projectId] : []),
    query<{ status: string; cnt: number }>(statusQuery, projectId ? [projectId] : []),
  ]);

  const bySeverity = { info: 0, warn: 0, critical: 0 };
  for (const row of severityRows) {
    if (row.severity in bySeverity) {
      bySeverity[row.severity as keyof typeof bySeverity] = row.cnt;
    }
  }

  const byStatus = { open: 0, acknowledged: 0, resolved: 0 };
  for (const row of statusRows) {
    if (row.status in byStatus) {
      byStatus[row.status as keyof typeof byStatus] = row.cnt;
    }
  }

  return {
    total_open: byStatus.open,
    by_severity: bySeverity,
    by_status: byStatus,
  };
}
