-- Schema 24（依赖 schema 21）：已验收上游任务的本机证据引用。
-- 引用只提供可追踪上下文，不授予执行权，也不替代下游 verification/reviewer/人工验收。
CREATE TABLE IF NOT EXISTS task_evidence_references (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL COMMENT '消费证据的下游任务',
  upstream_task_id BIGINT NOT NULL COMMENT '已完成并人工验收的上游任务',
  upstream_run_id BIGINT NOT NULL COMMENT '上游已验收 execute run',
  upstream_execution_version INT UNSIGNED NOT NULL,
  execution_history_record_id BIGINT NOT NULL COMMENT '本机 local execution_version 账本记录',
  execution_artifact_sha256 CHAR(64) NULL COMMENT '超大 execution payload 的内容寻址 CAS；inline 时为 NULL',
  workspace_snapshot_id VARCHAR(80) NOT NULL,
  evidence_root_sha256 CHAR(64) NOT NULL,
  acceptance_audit_event_id BIGINT NOT NULL,
  acceptance_event_sha256 CHAR(64) NOT NULL,
  execution_payload_sha256 CHAR(64) NOT NULL,
  workspace_manifest_sha256 CHAR(64) NOT NULL,
  workspace_artifact_count INT UNSIGNED NOT NULL,
  binding_sha256 CHAR(64) NOT NULL COMMENT '包含创建元数据和安全边界的规范化引用 hash',
  trust_source ENUM('local_control') NOT NULL DEFAULT 'local_control',
  attestation ENUM('unsigned_internal') NOT NULL DEFAULT 'unsigned_internal',
  usage_scope ENUM('context_only') NOT NULL DEFAULT 'context_only',
  created_by VARCHAR(128) NOT NULL,
  request_id VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  UNIQUE KEY uq_task_evidence_reference_upstream (task_id, upstream_task_id),
  UNIQUE KEY uq_task_evidence_reference_binding (task_id, binding_sha256),
  INDEX idx_task_evidence_reference_upstream (upstream_task_id, task_id),
  INDEX idx_task_evidence_reference_acceptance (acceptance_audit_event_id),
  INDEX idx_task_evidence_reference_history (execution_history_record_id),
  INDEX idx_task_evidence_reference_artifact (execution_artifact_sha256),
  CONSTRAINT chk_task_evidence_reference_no_self CHECK (task_id <> upstream_task_id),
  CONSTRAINT chk_task_evidence_reference_version CHECK (upstream_execution_version > 0),
  CONSTRAINT chk_task_evidence_reference_artifact_count CHECK (workspace_artifact_count > 0),
  CONSTRAINT fk_task_evidence_reference_task
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  CONSTRAINT fk_task_evidence_reference_upstream
    FOREIGN KEY (upstream_task_id) REFERENCES tasks(id) ON DELETE RESTRICT,
  CONSTRAINT fk_task_evidence_reference_run
    FOREIGN KEY (upstream_run_id) REFERENCES task_runs(id) ON DELETE RESTRICT,
  CONSTRAINT fk_task_evidence_reference_history
    FOREIGN KEY (execution_history_record_id) REFERENCES task_history_records(id) ON DELETE RESTRICT,
  CONSTRAINT fk_task_evidence_reference_artifact
    FOREIGN KEY (execution_artifact_sha256) REFERENCES content_artifacts(sha256) ON DELETE RESTRICT,
  CONSTRAINT fk_task_evidence_reference_acceptance
    FOREIGN KEY (acceptance_audit_event_id) REFERENCES task_audit_events(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
