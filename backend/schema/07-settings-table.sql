-- Settings 表：存储系统配置
-- 使用 key-value 模式，支持 JSON 值

CREATE TABLE IF NOT EXISTS settings (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  `key` VARCHAR(100) NOT NULL UNIQUE,
  value JSON NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_key (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 插入默认 Agent 配置
INSERT IGNORE INTO settings (`key`, value) VALUES (
  'agent_config',
  JSON_ARRAY(
    JSON_OBJECT('role', 'A', 'name', 'Codex', 'provider', 'codex', 'cliPath', 'codex', 'model', 'gpt-5.6-sol', 'reasoningEffort', 'xhigh', 'serviceTier', 'fast', 'enabled', true),
    JSON_OBJECT('role', 'B', 'name', 'Codex', 'provider', 'codex', 'cliPath', 'codex', 'model', 'gpt-5.6-terra', 'reasoningEffort', 'xhigh', 'serviceTier', 'default', 'enabled', true),
    JSON_OBJECT('role', 'C', 'name', 'Codex', 'provider', 'codex', 'cliPath', 'codex', 'model', 'gpt-5.6-terra', 'reasoningEffort', 'xhigh', 'serviceTier', 'default', 'enabled', true)
  )
);

-- 默认使用较大的硬上限。Agent 间传递不做静默截断，超过目标角色总上限时明确失败。
INSERT IGNORE INTO settings (`key`, value) VALUES (
  'content_limits',
  JSON_OBJECT(
    'taskFields', JSON_OBJECT(
      'requirementChars', 500000,
      'descriptionChars', 500000,
      'feedbackChars', 500000,
      'chatMessageChars', 500000,
      'reviewDecisionCommentChars', 200000,
      'commitMessageChars', 20000
    ),
    'agents', JSON_OBJECT(
      'A', JSON_OBJECT('inputChars', 2000000, 'outputChars', 1000000),
      'B', JSON_OBJECT('inputChars', 2000000, 'outputChars', 1000000),
      'C', JSON_OBJECT('inputChars', 2000000, 'outputChars', 1000000)
    )
  )
);

-- 方案/执行循环的全局基础最大轮数；Ultracode/Workflow 的额外轮数由编排器叠加。
INSERT IGNORE INTO settings (`key`, value) VALUES (
  'iteration_config',
  JSON_OBJECT(
    'maxPlanIterations', 5,
    'maxExecutionIterations', 3
  )
);
