import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rollbackToBase, verifyTaskBranch } from './git-service.js'

function git(project: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: project,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

describe('git-service strict branch safety', () => {
  it('verifies base ancestry and removes untracked files on explicit clean rollback', () => {
    const project = mkdtempSync(join(tmpdir(), 'agent-manager-git-'))
    try {
      git(project, 'init')
      git(project, 'config', 'user.email', 'test@example.com')
      git(project, 'config', 'user.name', 'Test')
      writeFileSync(join(project, 'tracked.txt'), 'base\n')
      git(project, 'add', 'tracked.txt')
      git(project, 'commit', '-m', 'base')
      const base = git(project, 'rev-parse', 'HEAD')
      git(project, 'checkout', '-b', 'ai-task/42')

      writeFileSync(join(project, 'tracked.txt'), 'changed\n')
      git(project, 'add', 'tracked.txt')
      git(project, 'commit', '-m', 'change')
      writeFileSync(join(project, 'untracked.txt'), 'remove me\n')

      assert.equal(verifyTaskBranch(project, '42', base).ok, true)
      const rollback = rollbackToBase(project, base, true)
      assert.equal(rollback.success, true)
      assert.equal(git(project, 'rev-parse', 'HEAD'), base)
      assert.equal(existsSync(join(project, 'untracked.txt')), false)
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  })
})
