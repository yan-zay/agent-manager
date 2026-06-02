-- V3.3: Alerts and worker health tables
-- V4: Enhanced with source, fingerprint, ack/ignore
--
-- V4 migration for existing installations (run manually, one column at a time):
--   ALTER TABLE workflow_alerts ADD COLUMN source VARCHAR(32) DEFAULT 'dispatcher' AFTER category;
--   ALTER TABLE workflow_alerts ADD COLUMN fingerprint VARCHAR(128) NULL AFTER source;
--   ALTER TABLE workflow_alerts ADD COLUMN first_seen_at DATETIME(3) NULL AFTER fingerprint;
--   ALTER TABLE workflow_alerts ADD COLUMN last_seen_at DATETIME(3) NULL AFTER first_seen_at;
--   ALTER TABLE workflow_alerts ADD COLUMN acknowledged_by VARCHAR(64) NULL AFTER resolved_by;
--   ALTER TABLE workflow_alerts ADD COLUMN resolution_note TEXT NULL AFTER acknowledged_by;
--   ALTER TABLE workflow_alerts ADD KEY idx_fingerprint_status (fingerprint, status);

USE ai_factory;

CREATE TABLE IF NOT EXISTS workflow_alerts (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  project_id VARCHAR(64) NOT NULL,
  issue_id BIGINT NULL,
  worker_id VARCHAR(64) NULL,
  severity VARCHAR(16) NOT NULL COMMENT 'info/warn/critical',
  category VARCHAR(64) NOT NULL COMMENT 'stuck-issue/worker-health/dispatcher/github/config',
  source VARCHAR(32) DEFAULT 'dispatcher' COMMENT 'dispatcher/recheck/manual',
  fingerprint VARCHAR(128) NULL,
  first_seen_at DATETIME(3) NULL,
  last_seen_at DATETIME(3) NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'open' COMMENT 'open/acknowledged/resolved/ignored',
  title VARCHAR(255) NOT NULL,
  message TEXT NOT NULL,
  payload_json JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at DATETIME(3) NULL,
  resolved_by VARCHAR(64) NULL,
  acknowledged_by VARCHAR(64) NULL,
  resolution_note TEXT NULL,
  KEY idx_project_status_time (project_id, status, created_at),
  KEY idx_category_status (category, status),
  KEY idx_fingerprint_status (fingerprint, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS worker_health_events (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  project_id VARCHAR(64) NULL,
  worker_id VARCHAR(64) NOT NULL,
  role VARCHAR(16) NULL,
  event_type VARCHAR(64) NOT NULL COMMENT 'heartbeat_timeout/process_died/consecutive_failures/stuck_on_issue/recovered',
  message TEXT NOT NULL,
  payload_json JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_worker_time (worker_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
