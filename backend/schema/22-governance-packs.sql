CREATE TABLE IF NOT EXISTS governance_packs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  pack_key VARCHAR(160) NOT NULL,
  kind ENUM('risk_policy', 'verification_profile') NOT NULL,
  version VARCHAR(64) NOT NULL,
  schema_version VARCHAR(80) NOT NULL,
  manifest_json JSON NOT NULL,
  manifest_sha256 CHAR(64) NOT NULL,
  source ENUM('builtin', 'imported_untrusted') NOT NULL,
  created_by VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_governance_pack_key_version (pack_key, version),
  INDEX idx_governance_pack_kind_source (kind, source, pack_key),
  INDEX idx_governance_pack_sha256 (manifest_sha256)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS governance_pack_activations (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  pack_id BIGINT NOT NULL,
  target_kind ENUM('global', 'repository') NOT NULL,
  target_key VARCHAR(1000) NOT NULL,
  target_key_sha256 CHAR(64) NOT NULL,
  expected_manifest_sha256 CHAR(64) NOT NULL,
  expected_impact_sha256 CHAR(64) NOT NULL,
  previous_gate_sha256 CHAR(64) NOT NULL,
  applied_payload_sha256 CHAR(64) NOT NULL,
  applied_resource_ref VARCHAR(1000) NOT NULL,
  relaxations JSON NOT NULL,
  relaxation_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  activation_reason VARCHAR(500) NOT NULL,
  activated_by VARCHAR(128) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  active_target_guard CHAR(64)
    GENERATED ALWAYS AS (CASE WHEN active = TRUE THEN target_key_sha256 ELSE NULL END) STORED,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  superseded_at DATETIME(3) NULL,
  INDEX idx_governance_pack_activation_target (target_kind, target_key_sha256, active, created_at),
  INDEX idx_governance_pack_activation_pack (pack_id, created_at),
  UNIQUE KEY uq_governance_pack_active_target (target_kind, active_target_guard),
  CONSTRAINT fk_governance_pack_activation_pack
    FOREIGN KEY (pack_id) REFERENCES governance_packs(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
