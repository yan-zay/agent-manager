-- AI-Factory V2: dispatcher_events 调度事件表
-- 记录 D-dispatcher 每次循环执行的动作、错误、队列快照

USE ai_factory;

CREATE TABLE IF NOT EXISTS dispatcher_events (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  run_id VARCHAR(64) NULL COMMENT '调度运行 ID',
  project_id VARCHAR(64) NOT NULL,
  level VARCHAR(16) NOT NULL DEFAULT 'info' COMMENT 'debug/info/event/warn/error',
  category VARCHAR(64) NOT NULL COMMENT 'lifecycle/github-sync/label-sync/claim-recovery/changes-recovery/merge-sync/worker-supervisor/queue/lock/error',
  message TEXT NOT NULL,
  payload_json JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  KEY idx_run_time (run_id, created_at),
  KEY idx_project_cat_time (project_id, category, created_at),
  KEY idx_level_time (level, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='AI-Factory D-dispatcher 调度事件日志';
