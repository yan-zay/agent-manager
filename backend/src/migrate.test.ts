import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { retrySafeMigrationStatement } from './migrate.js'

describe('migration crash recovery', () => {
  it('makes the migration 18 error redaction retry-safe without changing other statements', () => {
    const original = `UPDATE agent_invocations
   SET error_message = CONCAT('LEGACY_ERROR sha256:', SHA2(error_message, 256))
 WHERE error_message IS NOT NULL`
    const safe = retrySafeMigrationStatement('18-observability-slo.sql', 2, original)
    assert.match(safe, /error_message NOT REGEXP/)
    assert.equal(retrySafeMigrationStatement('20-task-worktrees.sql', 0, original), original)
  })
})
