-- P1 normalized task history and general content-addressed artifacts.
-- Columns on tasks are added by the introspection-driven compatibility step in migrate.ts so a
-- migration interrupted between ALTER statements remains safely retryable.

CREATE TABLE IF NOT EXISTS content_artifacts (
  sha256 CHAR(64) PRIMARY KEY,
  size_bytes BIGINT UNSIGNED NOT NULL,
  media_type VARCHAR(128) NOT NULL,
  storage_namespace VARCHAR(32) NOT NULL DEFAULT 'sha256',
  retention_until DATETIME(3) NULL,
  first_recorded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_verified_at DATETIME(3) NULL,
  CHECK (size_bytes >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_history_records (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  record_kind VARCHAR(32) NOT NULL,
  sequence_no BIGINT UNSIGNED NOT NULL,
  logical_id VARCHAR(128) NULL,
  inline_payload JSON NULL,
  artifact_sha256 CHAR(64) NULL,
  payload_sha256 CHAR(64) NOT NULL,
  trust_level ENUM('local', 'imported_untrusted') NOT NULL DEFAULT 'local',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_task_history_sequence (task_id, record_kind, sequence_no),
  INDEX idx_task_history_logical_id (task_id, record_kind, logical_id),
  INDEX idx_task_history_artifact (artifact_sha256),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (artifact_sha256) REFERENCES content_artifacts(sha256) ON DELETE RESTRICT,
  CHECK ((inline_payload IS NULL) <> (artifact_sha256 IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_imported_evidence (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  evidence_kind VARCHAR(32) NOT NULL,
  artifact_sha256 CHAR(64) NOT NULL,
  claimed_root_sha256 CHAR(64) NULL,
  internal_integrity ENUM('not_declared', 'verified') NOT NULL DEFAULT 'not_declared',
  trust_level ENUM('imported_untrusted') NOT NULL DEFAULT 'imported_untrusted',
  received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_task_imported_evidence_task (task_id, id),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (artifact_sha256) REFERENCES content_artifacts(sha256) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_history_migration_backups (
  task_id BIGINT PRIMARY KEY,
  source_storage_version TINYINT UNSIGNED NOT NULL,
  messages JSON NOT NULL,
  plan_versions JSON NOT NULL,
  execution_versions JSON NOT NULL,
  code_reviews JSON NOT NULL,
  source_sha256 CHAR(64) NOT NULL,
  migrated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  rollback_expires_at DATETIME(3) NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS data_lifecycle_operations (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  operation_type VARCHAR(32) NOT NULL,
  operation_id CHAR(36) NOT NULL,
  status ENUM('started', 'completed', 'failed') NOT NULL,
  manifest_sha256 CHAR(64) NULL,
  details JSON NOT NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at DATETIME(3) NULL,
  UNIQUE KEY uq_data_lifecycle_operation (operation_id),
  INDEX idx_data_lifecycle_type_time (operation_type, started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
