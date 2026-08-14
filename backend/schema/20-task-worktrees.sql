ALTER TABLE tasks
  ADD COLUMN workspace_mode ENUM('strict_branch', 'worktree') NOT NULL DEFAULT 'strict_branch' AFTER base_commit;

ALTER TABLE tasks
  ADD COLUMN source_project_path VARCHAR(1000) NULL AFTER workspace_mode;

ALTER TABLE tasks
  ADD COLUMN worktree_path VARCHAR(1000) NULL AFTER source_project_path;

CREATE TABLE IF NOT EXISTS task_worktrees (
  task_id BIGINT PRIMARY KEY,
  source_project_path VARCHAR(1000) NOT NULL,
  worktree_path VARCHAR(1000) NOT NULL,
  worktree_path_sha256 CHAR(64) NOT NULL,
  branch_name VARCHAR(255) NOT NULL,
  base_commit CHAR(40) NOT NULL,
  state ENUM('creating', 'ready', 'recovery_required', 'cleanup_required', 'removed', 'failed') NOT NULL,
  estimated_bytes BIGINT UNSIGNED NOT NULL,
  last_observed_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_request_id VARCHAR(128) NOT NULL,
  last_error VARCHAR(2000) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  removed_at DATETIME(3) NULL,
  UNIQUE KEY uq_task_worktree_path_sha256 (worktree_path_sha256),
  INDEX idx_task_worktree_source_state (source_project_path(255), state),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
