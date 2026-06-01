import { query, queryOne, execute } from '../db';

export interface Alert {
  id: number;
  project_id: string;
  issue_id: number | null;
  worker_id: string | null;
  severity: 'info' | 'warn' | 'critical';
  category: string;
  status: 'open' | 'acknowledged' | 'resolved';
  title: string;
  message: string;
  payload_json: unknown;
  created_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
}

export interface CreateAlertParams {
  project_id: string;
  issue_id?: number | null;
  worker_id?: string | null;
  severity: 'info' | 'warn' | 'critical';
  category: string;
  title: string;
  message: string;
  payload?: unknown;
}

export async function createAlert(params: CreateAlertParams): Promise<number> {
  const result = await execute(
    `INSERT INTO workflow_alerts (project_id, issue_id, worker_id, severity, category, title, message, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.project_id,
      params.issue_id ?? null,
      params.worker_id ?? null,
      params.severity,
      params.category,
      params.title,
      params.message,
      params.payload ? JSON.stringify(params.payload) : null,
    ]
  );
  return result.insertId;
}

export interface ListAlertsParams {
  project_id?: string;
  status?: string;
  severity?: string;
  category?: string;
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
     WHERE id = ? AND status != 'resolved'`,
    [resolvedBy, id]
  );
  return result.affectedRows > 0;
}

export async function dedupeAlert(
  projectId: string,
  category: string,
  title: string,
  withinMinutes = 30
): Promise<boolean> {
  const existing = await queryOne<{ id: number }>(
    `SELECT id FROM workflow_alerts
     WHERE project_id = ? AND category = ? AND title = ? AND status != 'resolved'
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
