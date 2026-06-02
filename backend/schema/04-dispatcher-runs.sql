-- AI-Factory V3: dispatcher_runs / dispatcher_cycles 运行历史表
-- 记录 D-dispatcher 每次启动、停止、循环耗时、动作数量、错误数量

USE ai_factory;

-- 运行历史表
CREATE TABLE IF NOT EXISTS dispatcher_runs (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  run_id VARCHAR(64) NOT NULL UNIQUE COMMENT '调度运行 ID',
  project_id VARCHAR(64) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'running' COMMENT 'running/stopped/failed',
  started_at DATETIME(3) NOT NULL,
  stopped_at DATETIME(3) NULL,
  duration_ms INT NULL COMMENT '运行时长（毫秒）',
  cycle_count INT DEFAULT 0 COMMENT '循环次数',
  action_count INT DEFAULT 0 COMMENT '动作总数',
  error_count INT DEFAULT 0 COMMENT '错误总数',
  stopped_by VARCHAR(64) NULL COMMENT '停止者：user/system/crash',
  stop_reason TEXT NULL COMMENT '停止原因',
  dry_run TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1=dry-run, 0=real run',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  KEY idx_project_time (project_id, started_at),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='AI-Factory D-dispatcher 运行历史';

-- V4: for existing databases, run this to add dry_run column:
-- ALTER TABLE dispatcher_runs ADD COLUMN dry_run TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1=dry-run, 0=real run' AFTER stop_reason;

-- 周期明细表
CREATE TABLE IF NOT EXISTS dispatcher_cycles (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  run_id VARCHAR(64) NOT NULL COMMENT '调度运行 ID',
  cycle_index INT NOT NULL COMMENT '循环序号',
  started_at DATETIME(3) NOT NULL,
  duration_ms INT NULL COMMENT '循环耗时（毫秒）',
  actions_taken INT DEFAULT 0 COMMENT '执行动作数',
  errors INT DEFAULT 0 COMMENT '错误数',
  queue_snapshot JSON NULL COMMENT '队列快照',
  error_details JSON NULL COMMENT '错误详情',

  KEY idx_run_cycle (run_id, cycle_index),
  KEY idx_run_time (run_id, started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='AI-Factory D-dispatcher 循环明细';
