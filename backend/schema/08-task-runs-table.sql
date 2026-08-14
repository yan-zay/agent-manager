-- 任务运行实例表 - 每次 plan/execute 都是一条独立记录
CREATE TABLE IF NOT EXISTS task_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  run_type ENUM('plan', 'execute') NOT NULL,
  status ENUM('running', 'paused', 'completed', 'failed', 'cancelled') NOT NULL DEFAULT 'running',

  -- Agent 信息
  agent_role ENUM('A', 'B', 'C') NOT NULL DEFAULT 'A',
  authorization_id BIGINT NULL COMMENT 'authorization evidence used for a write run',
  config_snapshot JSON NULL COMMENT 'immutable task/provider/policy snapshot at run admission',

  -- 执行结果
  result JSON,
  error_message TEXT,

  -- 时间戳
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMP NULL,

  -- 索引
  INDEX idx_task_id (task_id),
  INDEX idx_status (status),
  INDEX idx_run_type (run_type),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
