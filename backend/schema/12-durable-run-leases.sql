-- Durable task/project run leases. Rows are never deleted so fencing tokens cannot be reused.
CREATE TABLE IF NOT EXISTS control_plane_leases (
  resource_type ENUM('task', 'project') NOT NULL,
  resource_key_sha256 CHAR(64) NOT NULL,
  canonical_resource VARCHAR(2048) NOT NULL,
  holder_id VARCHAR(128) NULL,
  fencing_token BIGINT UNSIGNED NOT NULL DEFAULT 0,
  run_id BIGINT NULL,
  acquired_at DATETIME(3) NULL,
  heartbeat_at DATETIME(3) NULL,
  expires_at DATETIME(3) NOT NULL DEFAULT '1970-01-01 00:00:00.000',
  PRIMARY KEY (resource_type, resource_key_sha256),
  INDEX idx_control_plane_leases_run (run_id),
  INDEX idx_control_plane_leases_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
