import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkoutBranch,
  checkoutTaskBranch,
  getCurrentCommit,
  isValidBranchName,
  rollbackToBase,
  verifyTaskBranch
} from './git-service.js'

function git(project: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: project,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

describe('git-service strict branch safety', () => {
  it('validates branch names and preserves full commit SHAs', () => {
    assert.equal(isValidBranchName('main'), true)
    assert.equal(isValidBranchName('feature/safe-name'), true)
    assert.equal(isValidBranchName('--upload-pack=evil'), false)
    assert.equal(isValidBranchName('bad..name'), false)

    const project = mkdtempSync(join(tmpdir(), 'agent-manager-git-sha-'))
    try {
      git(project, 'init')
      git(project, 'config', 'user.email', 'test@example.com')
      git(project, 'config', 'user.name', 'Test')
      writeFileSync(join(project, 'tracked.txt'), 'base\n')
      git(project, 'add', 'tracked.txt')
      git(project, 'commit', '-m', 'base')
      assert.equal(getCurrentCommit(project)?.length, 40)
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('does not switch branches when the original workspace is dirty', () => {
    const project = mkdtempSync(join(tmpdir(), 'agent-manager-git-dirty-'))
    try {
      git(project, 'init')
      git(project, 'config', 'user.email', 'test@example.com')
      git(project, 'config', 'user.name', 'Test')
      writeFileSync(join(project, 'tracked.txt'), 'base\n')
      git(project, 'add', 'tracked.txt')
      git(project, 'commit', '-m', 'base')
      const originalBranch = git(project, 'branch', '--show-current')
      git(project, 'branch', 'other')
      writeFileSync(join(project, 'tracked.txt'), 'dirty\n')

      const result = checkoutBranch(project, 'other')
      assert.equal(result.success, false)
      assert.match(result.error || '', /未提交变更/)
      assert.equal(git(project, 'branch', '--show-current'), originalBranch)
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('allows an existing task branch to contain commits after its base', () => {
    const project = mkdtempSync(join(tmpdir(), 'agent-manager-git-existing-'))
    try {
      git(project, 'init')
      git(project, 'config', 'user.email', 'test@example.com')
      git(project, 'config', 'user.name', 'Test')
      writeFileSync(join(project, 'tracked.txt'), 'base\n')
      git(project, 'add', 'tracked.txt')
      git(project, 'commit', '-m', 'base')
      const base = git(project, 'rev-parse', 'HEAD')
      git(project, 'checkout', '-b', 'ai-task/7')
      writeFileSync(join(project, 'tracked.txt'), 'task change\n')
      git(project, 'add', 'tracked.txt')
      git(project, 'commit', '-m', 'task change')
      git(project, 'checkout', '-')

      const result = checkoutTaskBranch(project, '7', base)
      assert.equal(result.success, true)
      assert.equal(result.currentBranch, 'ai-task/7')
      assert.equal(result.headCommit.length, 40)
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  })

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
