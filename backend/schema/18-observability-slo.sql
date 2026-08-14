ALTER TABLE agent_invocations
  ADD COLUMN request_id VARCHAR(128) NULL AFTER run_id;

ALTER TABLE agent_invocations
  ADD INDEX idx_agent_invocations_request (request_id);

UPDATE agent_invocations
   SET error_message = CONCAT('LEGACY_ERROR sha256:', SHA2(error_message, 256))
 WHERE error_message IS NOT NULL;

CREATE TABLE IF NOT EXISTS observability_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  occurred_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  level ENUM('info', 'warn', 'error') NOT NULL,
  event_type VARCHAR(96) NOT NULL,
  request_id VARCHAR(128) NULL,
  task_id BIGINT NULL,
  run_id BIGINT NULL,
  invocation_id BIGINT NULL,
  provider VARCHAR(64) NULL,
  model VARCHAR(255) NULL,
  phase VARCHAR(64) NULL,
  outcome VARCHAR(32) NULL,
  duration_ms BIGINT UNSIGNED NULL,
  error_code VARCHAR(96) NULL,
  error_sha256 CHAR(64) NULL,
  attributes JSON NOT NULL,
  INDEX idx_observability_events_time (occurred_at),
  INDEX idx_observability_events_task (task_id, occurred_at),
  INDEX idx_observability_events_type (event_type, occurred_at),
  INDEX idx_observability_events_request (request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS observability_alerts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  fingerprint_sha256 CHAR(64) NOT NULL,
  alert_type VARCHAR(64) NOT NULL,
  severity ENUM('warning', 'critical') NOT NULL,
  status ENUM('active', 'resolved') NOT NULL DEFAULT 'active',
  task_id BIGINT NULL,
  run_id BIGINT NULL,
  invocation_id BIGINT NULL,
  request_id VARCHAR(128) NULL,
  first_triggered_at DATETIME(3) NOT NULL,
  last_triggered_at DATETIME(3) NOT NULL,
  occurrence_count BIGINT UNSIGNED NOT NULL DEFAULT 1,
  payload JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_observability_alert_fingerprint (fingerprint_sha256),
  INDEX idx_observability_alert_status (status, last_triggered_at),
  INDEX idx_observability_alert_task (task_id, last_triggered_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
