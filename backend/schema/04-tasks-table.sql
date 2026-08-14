-- 任务表 - 存储任务会话
CREATE TABLE IF NOT EXISTS tasks (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  description LONGTEXT,
  requirement LONGTEXT NOT NULL,
  status ENUM('planning', 'plan_ready', 'approved', 'executing', 'reviewing', 'awaiting_acceptance', 'completed', 'failed', 'cancelled') NOT NULL DEFAULT 'planning',
  auto_execute BOOLEAN NOT NULL DEFAULT FALSE COMMENT '无人值守执行：跳过方案人工批准并持续执行到待验收、失败或取消',
  ultracode BOOLEAN NOT NULL DEFAULT FALSE,
  workflow BOOLEAN NOT NULL DEFAULT FALSE,
  project_name VARCHAR(255),
  project_path VARCHAR(500),
  branch VARCHAR(100) DEFAULT 'main',
  base_commit VARCHAR(40) DEFAULT NULL COMMENT '执行前基准 commit SHA（用于回滚和 diff 计算）',
  path_policy JSON DEFAULT NULL COMMENT '{"allow":[],"deny":[]}，任务级变更路径门禁',
  verification_waiver JSON DEFAULT NULL COMMENT '无可用验证命令时的人工显式豁免及理由',

  -- 聊天群式交互消息
  messages JSON NOT NULL,

  -- 方案阶段数据（JSON）
  plan_versions JSON NOT NULL,
  final_plan JSON,
  human_approval JSON,

  -- 执行阶段数据（JSON）
  execution_versions JSON NOT NULL,
  code_reviews JSON NOT NULL,

  -- Agent 配置和 Token 统计
  agent_config JSON,
  token_usage JSON,

  -- 时间戳
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  -- 索引
  INDEX idx_status (status),
  INDEX idx_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 任务日志表 - 记录任务操作历史
CREATE TABLE IF NOT EXISTS task_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  action VARCHAR(50) NOT NULL,
  agent_role ENUM('A', 'B', 'C', 'human', 'system') DEFAULT NULL,
  details JSON,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

  INDEX idx_task_id (task_id),
  INDEX idx_action (action),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
