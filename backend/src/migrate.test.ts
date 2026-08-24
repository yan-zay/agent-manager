import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  databaseMigrationLockName,
  retrySafeMigrationStatement
} from './migrate.js'
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  DATABASE_SCHEMA_FILES,
  databaseSchemaFileVersion
} from './schema-version.js'

describe('database schema manifest', () => {
  it('is ordered, unique, and ends at the declared current schema', () => {
    const versions = DATABASE_SCHEMA_FILES.map(databaseSchemaFileVersion)
    assert.deepEqual(
      [...versions].sort((left, right) => left - right),
      versions
    )
    assert.equal(new Set(versions).size, versions.length)
    assert.equal(versions.at(-1), CURRENT_DATABASE_SCHEMA_VERSION)
    assert.equal(
      DATABASE_SCHEMA_FILES.at(-1),
      '24-task-evidence-references.sql'
    )
  })
})

describe('migration crash recovery', () => {
  it('makes the migration 18 error redaction retry-safe without changing other statements', () => {
    const original = `UPDATE agent_invocations
   SET error_message = CONCAT('LEGACY_ERROR sha256:', SHA2(error_message, 256))
 WHERE error_message IS NOT NULL`
    const safe = retrySafeMigrationStatement(
      '18-observability-slo.sql',
      2,
      original
    )
    assert.match(safe, /error_message NOT REGEXP/)
    assert.equal(
      retrySafeMigrationStatement('20-task-worktrees.sql', 0, original),
      original
    )
  })
})

describe('migration database lock partitioning', () => {
  it('serializes the same schema without blocking unrelated integration schemas', () => {
    assert.equal(
      databaseMigrationLockName('AI_FACTORY_TEST'),
      databaseMigrationLockName('ai_factory_test')
    )
    assert.notEqual(
      databaseMigrationLockName('ai_factory_suite_a'),
      databaseMigrationLockName('ai_factory_suite_b')
    )
    assert.ok(databaseMigrationLockName('ai_factory_suite_a').length <= 64)
  })
})
