-- Schema 21（依赖 schema 20）：复合任务依赖图与跨项目队列底座。
-- 所有语句均幂等；DDL 或种子行已提交但 migration ledger 尚未写入时可安全重放。
CREATE TABLE IF NOT EXISTS task_dependencies (
  task_id BIGINT NOT NULL COMMENT '被阻塞/编排的下游任务',
  depends_on_task_id BIGINT NOT NULL COMMENT '必须先完成人工验收的上游任务',
  created_by VARCHAR(128) NOT NULL COMMENT '创建依赖关系的本地 actor',
  request_id VARCHAR(128) NOT NULL COMMENT '控制面请求关联 ID',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  PRIMARY KEY (task_id, depends_on_task_id),
  INDEX idx_task_dependencies_upstream (depends_on_task_id, task_id),
  CONSTRAINT chk_task_dependencies_no_self CHECK (task_id <> depends_on_task_id),
  CONSTRAINT fk_task_dependencies_task
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_task_dependencies_upstream
    FOREIGN KEY (depends_on_task_id) REFERENCES tasks(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 图写入在同一业务事务内锁定此行，避免额外占用第二个连接，也能跨进程串行化插边。
CREATE TABLE IF NOT EXISTS task_dependency_graph_mutex (
  id TINYINT UNSIGNED PRIMARY KEY,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT chk_task_dependency_graph_mutex_singleton CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO task_dependency_graph_mutex (id) VALUES (1);
