CREATE TABLE IF NOT EXISTS task_authorizations (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  authorization_type VARCHAR(64) NOT NULL,
  actor_type ENUM('human', 'system') NOT NULL,
  actor_label VARCHAR(255) NOT NULL,
  request_id VARCHAR(128) NOT NULL,
  policy_version VARCHAR(32) NOT NULL,
  risk_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  plan_sha256 CHAR(64) NULL,
  parent_authorization_id BIGINT NULL,
  metadata JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_task_authorizations_task (task_id, created_at),
  INDEX idx_task_authorizations_request (request_id),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (parent_authorization_id) REFERENCES task_authorizations(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_audit_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  run_id BIGINT NULL,
  authorization_id BIGINT NULL,
  event_type VARCHAR(96) NOT NULL,
  actor_type ENUM('human', 'system') NOT NULL,
  request_id VARCHAR(128) NOT NULL,
  payload JSON NOT NULL,
  payload_sha256 CHAR(64) NOT NULL,
  previous_event_sha256 CHAR(64) NULL,
  event_sha256 CHAR(64) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_task_audit_hash (task_id, event_sha256),
  INDEX idx_task_audit_task (task_id, id),
  INDEX idx_task_audit_request (request_id),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (run_id) REFERENCES task_runs(id) ON DELETE SET NULL,
  FOREIGN KEY (authorization_id) REFERENCES task_authorizations(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
