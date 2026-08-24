import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { getAllowedProjectRoots, isValidProjectPath } from '../utils/paths.js'
import { getVerificationCommandsValidationError } from './workspace.js'

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

describe('workspace production policies', () => {
  it('reads, trims, and applies configured project roots', () => {
    const original = process.env.AI_FACTORY_PROJECT_ROOTS
    const root = process.platform === 'win32' ? 'C:/AllowedRoot' : '/tmp/allowed-root'
    process.env.AI_FACTORY_PROJECT_ROOTS = ` ${root} , ${root}/nested `
    try {
      assert.deepEqual(getAllowedProjectRoots(), [root, `${root}/nested`])
      assert.equal(isValidProjectPath(`${root}/project`), true)
      assert.equal(isValidProjectPath(`${root}-outside/project`), false)
    } finally {
      restoreEnv('AI_FACTORY_PROJECT_ROOTS', original)
    }
  })

  it('validates verification command structure and limits', () => {
    assert.equal(
      getVerificationCommandsValidationError([
        {
          name: 'test',
          command: 'npm test',
          required: true,
          timeout: 120000,
          envAllowlist: ['BUILD_MODE']
        }
      ]),
      null
    )
    assert.match(getVerificationCommandsValidationError(null) || '', /array/)
    assert.match(
      getVerificationCommandsValidationError([
        { name: 'test', command: 'npm test', timeout: -1 },
      ]) || '',
      /timeout/
    )
    assert.match(
      getVerificationCommandsValidationError([{ name: '', command: 'npm test' }]) || '',
      /name/
    )
    assert.match(
      getVerificationCommandsValidationError([
        { name: 'unsafe', command: 'npm test && echo bypassed' },
      ]) || '',
      /Shell operator/
    )
    assert.match(
      getVerificationCommandsValidationError([{ name: 'broken', command: 'npm "test' }]) || '',
      /Unclosed quote/
    )
    assert.match(
      getVerificationCommandsValidationError([
        { name: 'secret', command: 'npm test', envAllowlist: ['OPENAI_API_KEY'] }
      ]) || '',
      /Sensitive/
    )
    assert.match(
      getVerificationCommandsValidationError([
        { name: 'database', command: 'npm test', envAllowlist: ['AI_FACTORY_MYSQL_HOST'] }
      ]) || '',
      /restricted/
    )
    assert.match(
      getVerificationCommandsValidationError([
        { name: 'duplicate', command: 'npm test', envAllowlist: ['BUILD_MODE', 'build_mode'] }
      ]) || '',
      /duplicate/
    )
  })
})
