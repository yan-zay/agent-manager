-- Immutable per-task Verification Profile baseline, bound to base commit and workspace snapshot.
CREATE TABLE IF NOT EXISTS verification_baselines (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  run_id BIGINT NOT NULL,
  project_path VARCHAR(500) NOT NULL,
  base_commit CHAR(40) NOT NULL,
  workspace_snapshot_id VARCHAR(80) NOT NULL,
  profile_sha256 CHAR(64) NOT NULL,
  profile_version VARCHAR(128) NOT NULL,
  profile JSON NOT NULL,
  results JSON NOT NULL,
  evidence_sha256 CHAR(64) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE INDEX uq_verification_baseline_task_base (task_id, base_commit),
  INDEX idx_verification_baseline_run (run_id),
  CONSTRAINT fk_verification_baseline_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_verification_baseline_run FOREIGN KEY (run_id) REFERENCES task_runs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
