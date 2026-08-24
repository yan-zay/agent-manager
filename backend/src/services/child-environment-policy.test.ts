import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildRepositoryToolEnvironment,
  buildScrubbedChildEnvironment,
  getChildEnvironmentNameValidationError,
  isHardDeniedChildEnvironmentName,
  isSensitiveChildEnvironmentName,
  isSensitiveChildEnvironmentValue
} from './child-environment-policy.js'

describe('scrubbed child environment policy', () => {
  it('preserves only the cross-platform runtime baseline by default', () => {
    const unix = buildScrubbedChildEnvironment({
      platform: 'linux',
      source: {
        PATH: '/usr/local/bin:/usr/bin',
        HOME: '/home/runner',
        TMPDIR: '/tmp',
        LANG: 'zh_CN.UTF-8',
        INTERNAL_FEATURE_FLAG: 'not-inherited',
        AI_FACTORY_CONTROL_TOKEN: 'redacted-control-value',
        AI_FACTORY_MYSQL_PASSWORD: 'redacted-database-value'
      }
    })
    assert.deepEqual(unix, {
      PATH: '/usr/local/bin:/usr/bin',
      HOME: '/home/runner',
      TMPDIR: '/tmp',
      LANG: 'zh_CN.UTF-8'
    })

    const windows = buildScrubbedChildEnvironment({
      platform: 'win32',
      source: {
        Path: 'C:\\Windows\\System32',
        SystemRoot: 'C:\\Windows',
        TEMP: 'C:\\Temp',
        USERPROFILE: 'C:\\Users\\runner'
      }
    })
    assert.equal(windows.Path, 'C:\\Windows\\System32')
    assert.equal(windows.SystemRoot, 'C:\\Windows')
    assert.equal(windows.TEMP, 'C:\\Temp')
    assert.equal(windows.USERPROFILE, 'C:\\Users\\runner')
  })

  it('delegates only the explicitly allowed provider credential set', () => {
    const environment = buildScrubbedChildEnvironment({
      source: {
        OPENAI_API_KEY: 'provider-openai-key-value',
        OPENAI_BASE_URL: 'https://api.openai.example/v1',
        ANTHROPIC_API_KEY: 'redacted-anthropic-value',
        DEEPSEEK_API_KEY: 'redacted-deepseek-value'
      },
      allowedSensitiveNames: ['OPENAI_API_KEY', 'OPENAI_BASE_URL']
    })
    assert.equal('OPENAI_API_KEY' in environment, true)
    assert.equal('OPENAI_BASE_URL' in environment, true)
    assert.equal('ANTHROPIC_API_KEY' in environment, false)
    assert.equal('DEEPSEEK_API_KEY' in environment, false)
    assert.equal(environment.OPENAI_API_KEY, 'provider-openai-key-value')
  })

  it('hard-denies manager/database credentials even through allowlists and overlays', () => {
    const environment = buildScrubbedChildEnvironment({
      source: {
        AI_FACTORY_CONTROL_TOKEN: 'redacted-control-value',
        AI_FACTORY_MYSQL_PASSWORD: 'redacted-database-value',
        PGPASSWORD: 'redacted-postgres-value',
        DATABASE_URL: 'mysql://redacted.invalid/database'
      },
      allowedSensitiveNames: [
        'AI_FACTORY_CONTROL_TOKEN',
        'AI_FACTORY_MYSQL_PASSWORD',
        'PGPASSWORD',
        'DATABASE_URL'
      ],
      overlay: {
        AI_FACTORY_CONTROL_TOKEN: 'redacted-overlay-value',
        MYSQL_PWD: 'redacted-overlay-value',
        DATABASE_URL: 'mysql://redacted.invalid/overlay'
      }
    })
    assert.equal(Object.keys(environment).length, 0)
  })

  it('rejects credential-bearing provider URLs and database URIs under exact grants', () => {
    const environment = buildScrubbedChildEnvironment({
      source: {
        OPENAI_BASE_URL: 'https://operator:password@example.invalid/v1',
        OPENAI_API_KEY: ['postgresql:', '//operator:password@example.invalid/database'].join('')
      },
      allowedSensitiveNames: ['OPENAI_API_KEY', 'OPENAI_BASE_URL']
    })
    assert.deepEqual(environment, {})
  })

  it('supports an explicit project-safe allowlist but rejects disguised secret values', () => {
    const environment = buildScrubbedChildEnvironment({
      source: {
        BUILD_MODE: 'offline',
        RELEASE_ENDPOINT: 'https://example.invalid/artifacts',
        INNOCENT_NAME: 'token=redacted-value'
      },
      allowedNames: ['BUILD_MODE', 'RELEASE_ENDPOINT', 'INNOCENT_NAME']
    })
    assert.equal(environment.BUILD_MODE, 'offline')
    assert.equal(environment.RELEASE_ENDPOINT, 'https://example.invalid/artifacts')
    assert.equal('INNOCENT_NAME' in environment, false)
  })

  it('validates verification names without echoing their values', () => {
    assert.equal(getChildEnvironmentNameValidationError('BUILD_MODE'), null)
    assert.match(
      getChildEnvironmentNameValidationError('OPENAI_API_KEY') || '',
      /Sensitive/
    )
    assert.match(
      getChildEnvironmentNameValidationError('AI_FACTORY_MYSQL_HOST') || '',
      /restricted/
    )
    assert.equal(
      isSensitiveChildEnvironmentValue('postgresql://redacted.invalid/database'),
      true
    )
    assert.equal(isSensitiveChildEnvironmentValue('release-candidate'), false)
  })

  it('classifies every hard-denied control-plane and database name family', () => {
    for (const name of [
      'AI_FACTORY_CONTROL_TOKEN',
      'PGPASSWORD',
      'MYSQL_PWD',
      'DATABASE_URL',
      'REDIS_PASSWORD',
      'PGSERVICEFILE',
      'SQLALCHEMY_DATABASE_URI'
    ]) {
      assert.equal(isHardDeniedChildEnvironmentName(name), true, name)
      assert.equal(isSensitiveChildEnvironmentName(name), true, name)
    }
    assert.equal(isHardDeniedChildEnvironmentName('BUILD_MODE'), false)
    assert.equal(isSensitiveChildEnvironmentName('OPENAI_API_KEY'), true)
    assert.equal(isSensitiveChildEnvironmentName('RELEASE_SECRET'), true)
    assert.equal(isSensitiveChildEnvironmentName('BUILD_MODE'), false)
  })

  it('recognizes disguised secret value families used by non-sensitive allowlists', () => {
    for (const value of [
      ['-----BEGIN ', 'PRIVATE KEY-----'].join(''),
      'Bearer abcdefghijklmnop',
      ['sk', 'abcdefghijklmnopqrstuvwxyz'].join('-'),
      ['ghp', 'abcdefghijklmnopqrstuvwxyz'].join('_'),
      ['github', 'pat', 'abcdefghijklmnopqrstuvwxyz'].join('_'),
      'glpat-abcdefghijklmnopqrstuvwxyz',
      ['AKIA', 'ABCDEFGHIJKLMNOP'].join(''),
      'eyJheader.eyJpayload.signature',
      'https://example.invalid/path?token=hidden',
      'mongodb://example.invalid/database',
      'https://operator:password@example.invalid/path'
    ]) {
      assert.equal(isSensitiveChildEnvironmentValue(value), true, value)
    }
    assert.equal(isSensitiveChildEnvironmentValue('   '), false)
  })

  it('fails closed for malformed, NUL-bearing, and case-variant entries', () => {
    const environment = buildScrubbedChildEnvironment({
      platform: 'win32',
      source: {
        path: 'C:\\Windows\\System32',
        BUILD_MODE: 'offline',
        BAD_SOURCE: 'contains\0nul',
        VALUELESS: undefined
      },
      allowedNames: [' build_mode ', 'BAD_SOURCE', 'VALUELESS'],
      allowedSensitiveNames: [' openai_api_key '],
      overlay: {
        SAFE_OVERLAY: 'enabled',
        BAD_OVERLAY: 'contains\0nul',
        OPENAI_API_KEY: 'provider-openai-overlay-value'
      }
    })
    assert.equal(environment.path, 'C:\\Windows\\System32')
    assert.equal(environment.BUILD_MODE, 'offline')
    assert.equal(environment.SAFE_OVERLAY, 'enabled')
    assert.equal(environment.OPENAI_API_KEY, 'provider-openai-overlay-value')
    assert.equal('BAD_SOURCE' in environment, false)
    assert.equal('VALUELESS' in environment, false)
    assert.equal('BAD_OVERLAY' in environment, false)
    assert.match(getChildEnvironmentNameValidationError('bad-name') || '', /ASCII/)
    assert.doesNotThrow(() => buildScrubbedChildEnvironment())
  })

  it('builds a repository environment without inheriting process secrets', () => {
    const previous = process.env.AI_FACTORY_ENV_CANARY
    process.env.AI_FACTORY_ENV_CANARY = 'must-not-cross-process-boundary'
    try {
      const environment = buildRepositoryToolEnvironment({
        SAFE_REPOSITORY_FLAG: 'enabled',
        GIT_TERMINAL_PROMPT: '1',
        GIT_PAGER: 'less',
        DATABASE_URL: ['postgresql:', '//operator:password@example.invalid/database'].join('')
      })
      assert.equal(environment.GIT_TERMINAL_PROMPT, '0')
      assert.equal(environment.GIT_PAGER, 'cat')
      assert.equal(environment.SAFE_REPOSITORY_FLAG, 'enabled')
      assert.equal('AI_FACTORY_ENV_CANARY' in environment, false)
      assert.equal('DATABASE_URL' in environment, false)
    } finally {
      if (previous === undefined) delete process.env.AI_FACTORY_ENV_CANARY
      else process.env.AI_FACTORY_ENV_CANARY = previous
    }
  })
})
