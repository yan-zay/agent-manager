CREATE TABLE IF NOT EXISTS risk_policy_versions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  version INT UNSIGNED NOT NULL,
  policy_json JSON NOT NULL,
  policy_sha256 CHAR(64) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT FALSE,
  created_by VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_risk_policy_version (version),
  UNIQUE KEY uq_risk_policy_sha256 (policy_sha256),
  INDEX idx_risk_policy_active (active, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_policy_decisions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  stage ENUM('creation', 'pre_execution', 'post_execution') NOT NULL,
  policy_version INT UNSIGNED NOT NULL,
  policy_sha256 CHAR(64) NOT NULL,
  input_sha256 CHAR(64) NOT NULL,
  risk_level ENUM('low', 'medium', 'high') NOT NULL,
  requested_direct_execution BOOLEAN NOT NULL,
  direct_execution_allowed BOOLEAN NOT NULL,
  reasons JSON NOT NULL,
  inputs JSON NOT NULL,
  request_id VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_task_policy_decisions_task (task_id, created_at),
  INDEX idx_task_policy_decisions_policy (policy_version, risk_level),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_templates (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  description TEXT NULL,
  template_json JSON NOT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  built_in BOOLEAN NOT NULL DEFAULT FALSE,
  created_by VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_task_template_name (name),
  INDEX idx_task_template_enabled (enabled, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS task_creation_metrics (
  task_id BIGINT PRIMARY KEY,
  template_id BIGINT NULL,
  creation_duration_ms BIGINT UNSIGNED NULL,
  recorded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (template_id) REFERENCES task_templates(id) ON DELETE SET NULL,
  INDEX idx_task_creation_template (template_id, recorded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO task_templates
  (id, name, description, template_json, version, enabled, built_in, created_by)
VALUES
  (1, '安全缺陷修复', '限定变更路径、要求完整验证并保留人工方案批准。',
   JSON_OBJECT(
     'requirement', '修复已确认的安全缺陷，补充回归测试并说明威胁边界。',
     'branch', 'main',
     'pathPolicy', JSON_OBJECT('allow', JSON_ARRAY('src/**', 'test/**', 'tests/**'), 'deny', JSON_ARRAY('.github/**', '.env*')),
     'riskContext', JSON_OBJECT('expectedPaths', JSON_ARRAY('src/**', 'test/**', 'tests/**'), 'expectedChangedFiles', 12, 'expectedChangedBytes', 262144),
     'ultracode', false,
     'workflow', false
   ), 1, true, true, 'system'),
  (2, '测试与文档补强', '只允许测试和文档路径的小规模变更。',
   JSON_OBJECT(
     'requirement', '补充回归测试与维护文档，不改变生产行为。',
     'branch', 'main',
     'pathPolicy', JSON_OBJECT('allow', JSON_ARRAY('test/**', 'tests/**', 'docs/**', 'README.md'), 'deny', JSON_ARRAY()),
     'riskContext', JSON_OBJECT('expectedPaths', JSON_ARRAY('test/**', 'tests/**', 'docs/**', 'README.md'), 'expectedChangedFiles', 10, 'expectedChangedBytes', 196608),
     'ultracode', false,
     'workflow', false
   ), 1, true, true, 'system');
