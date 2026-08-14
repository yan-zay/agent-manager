CREATE TABLE IF NOT EXISTS task_resource_budgets (
  task_id BIGINT PRIMARY KEY,
  max_tokens BIGINT UNSIGNED NOT NULL,
  max_estimated_cost_usd DECIMAL(20,8) UNSIGNED NOT NULL,
  max_wall_clock_ms BIGINT UNSIGNED NOT NULL,
  max_artifact_bytes BIGINT UNSIGNED NOT NULL,
  max_output_bytes BIGINT UNSIGNED NOT NULL,
  max_process_rss_bytes BIGINT UNSIGNED NOT NULL,
  tokens_used BIGINT UNSIGNED NOT NULL DEFAULT 0,
  estimated_cost_usd_used DECIMAL(20,8) UNSIGNED NOT NULL DEFAULT 0,
  artifact_bytes_used BIGINT UNSIGNED NOT NULL DEFAULT 0,
  output_bytes_used BIGINT UNSIGNED NOT NULL DEFAULT 0,
  peak_process_rss_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  blocked_dimension VARCHAR(64) NULL,
  blocked_reason TEXT NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  blocked_at DATETIME(3) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_resource_budget_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  invocation_id BIGINT NULL,
  phase ENUM('preflight', 'postflight') NOT NULL,
  dimension VARCHAR(64) NOT NULL,
  reason TEXT NOT NULL,
  usage_snapshot JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_budget_events_task (task_id, created_at),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (invocation_id) REFERENCES agent_invocations(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS agent_invocation_queue (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  agent_role ENUM('A', 'B', 'C') NOT NULL,
  project_key_sha256 CHAR(64) NULL,
  status ENUM('waiting', 'admitted', 'completed', 'rejected', 'cancelled', 'timed_out') NOT NULL,
  wait_ms BIGINT UNSIGNED NOT NULL DEFAULT 0,
  reason VARCHAR(255) NULL,
  enqueued_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  admitted_at DATETIME(3) NULL,
  completed_at DATETIME(3) NULL,
  INDEX idx_invocation_queue_status (status, enqueued_at),
  INDEX idx_invocation_queue_task (task_id, enqueued_at),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
