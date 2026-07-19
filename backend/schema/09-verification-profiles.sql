-- 验证配置表 - 项目级 build/lint/test 验证矩阵
CREATE TABLE IF NOT EXISTS verification_profiles (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  project_path VARCHAR(500) NOT NULL,
  name VARCHAR(255) NOT NULL DEFAULT 'Default',
  commands JSON NOT NULL COMMENT '[{"name":"test","command":"npm test","required":true,"timeout":120000}]',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE INDEX idx_project_path (project_path)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
