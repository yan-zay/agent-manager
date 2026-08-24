-- Draft-only SCM delivery requests. This migration deliberately stores no provider credentials.
-- External writes remain impossible until a separately authorized adapter is registered.
CREATE TABLE IF NOT EXISTS task_delivery_requests (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  run_id BIGINT NOT NULL,
  provider VARCHAR(64) NOT NULL,
  delivery_mode ENUM('draft') NOT NULL DEFAULT 'draft',
  repository VARCHAR(512) NOT NULL,
  base_branch VARCHAR(255) NOT NULL,
  source_branch VARCHAR(255) NOT NULL,
  source_base_commit VARCHAR(64) NOT NULL,
  source_head_commit VARCHAR(64) NOT NULL,
  source_snapshot_id VARCHAR(71) NOT NULL,
  execution_version INT UNSIGNED NOT NULL,
  title VARCHAR(512) NOT NULL,
  body LONGTEXT NOT NULL,
  evidence_bundle JSON NOT NULL,
  evidence_sha256 CHAR(64) NOT NULL,
  state ENUM('prepared','authorized','publishing','published','failed','cancelled') NOT NULL DEFAULT 'prepared',
  provider_delivery_id VARCHAR(512) NULL,
  provider_delivery_url VARCHAR(2048) NULL,
  last_error VARCHAR(2000) NULL,
  created_by VARCHAR(255) NOT NULL,
  request_id VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_task_delivery_evidence_target
    (task_id, provider, repository(191), evidence_sha256),
  INDEX idx_task_delivery_task (task_id, id),
  INDEX idx_task_delivery_state (state, updated_at),
  INDEX idx_task_delivery_request (request_id),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (run_id) REFERENCES task_runs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A delivery authorization is intentionally separate from plan/run authorization. It is
-- short-lived, action-scoped and one-time consumable. Preparing or previewing a request never
-- creates one implicitly.
CREATE TABLE IF NOT EXISTS task_delivery_authorizations (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  delivery_request_id BIGINT NOT NULL,
  task_id BIGINT NOT NULL,
  actor_type ENUM('human') NOT NULL DEFAULT 'human',
  actor_label VARCHAR(255) NOT NULL,
  request_id VARCHAR(128) NOT NULL,
  policy_version VARCHAR(32) NOT NULL,
  risk_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  reason VARCHAR(1000) NOT NULL,
  authorized_actions JSON NOT NULL,
  evidence_sha256 CHAR(64) NOT NULL,
  source_snapshot_id VARCHAR(71) NOT NULL,
  source_head_commit VARCHAR(64) NOT NULL,
  source_branch VARCHAR(255) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  consumed_at DATETIME(3) NULL,
  revoked_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_task_delivery_auth_request (delivery_request_id, id),
  INDEX idx_task_delivery_auth_task (task_id, created_at),
  INDEX idx_task_delivery_auth_correlation (request_id),
  FOREIGN KEY (delivery_request_id) REFERENCES task_delivery_requests(id) ON DELETE CASCADE,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
