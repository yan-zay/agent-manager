import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  createIntegrationFixture,
  integrationDatabaseName,
  integrationDatabaseNameForRun,
  removeIntegrationFixture,
  trustedKernelDatabaseName
} from './integration-fixture.js'

describe('integration fixture isolation', () => {
  it('keeps database names unique, bounded, and gate-specific', () => {
    const previousIntegrationDatabase =
      process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE
    process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE =
      `${'long_base_'.repeat(10)}integration`
    try {
      const first = integrationDatabaseName('first_suite')
      const second = integrationDatabaseName('second_suite')
      const trusted = trustedKernelDatabaseName()
      const firstRun = integrationDatabaseNameForRun('nonce_suite', 'run_a')
      const secondRun = integrationDatabaseNameForRun('nonce_suite', 'run_b')
      assert.notEqual(first, second)
      assert.notEqual(firstRun, secondRun)
      assert.ok(first.length <= 64)
      assert.ok(second.length <= 64)
      assert.ok(trusted.length <= 64)
      assert.match(first, /_first_suite_[A-Za-z0-9_]+_integration$/)
      assert.match(second, /_second_suite_[A-Za-z0-9_]+_integration$/)
      assert.match(trusted, /_[A-Za-z0-9_]+_trusted_kernel$/)

      const previousApplicationDatabase = process.env.AI_FACTORY_MYSQL_DATABASE
      try {
        process.env.AI_FACTORY_MYSQL_DATABASE = first.toUpperCase()
        assert.throws(
          () => integrationDatabaseName('first_suite'),
          /configured application database/
        )
      } finally {
        if (previousApplicationDatabase === undefined)
          delete process.env.AI_FACTORY_MYSQL_DATABASE
        else process.env.AI_FACTORY_MYSQL_DATABASE = previousApplicationDatabase
      }
    } finally {
      if (previousIntegrationDatabase === undefined)
        delete process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE
      else
        process.env.AI_FACTORY_INTEGRATION_MYSQL_DATABASE =
          previousIntegrationDatabase
    }
  })

  it('creates and removes only a child of the controlled workspace root', async () => {
    const fixture = await createIntegrationFixture('helper_test')
    assert.equal(existsSync(fixture), true)
    await removeIntegrationFixture(fixture)
    assert.equal(existsSync(fixture), false)
  })
})
