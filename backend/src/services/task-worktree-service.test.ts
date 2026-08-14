import assert from 'node:assert/strict'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { afterEach, describe, it } from 'node:test'
import {
  getManagedWorktreeRoot,
  taskWorktreeInternals,
  validateTaskWorktreeOnDisk,
  type TaskWorktreeRecord
} from './task-worktree-service.js'

const roots: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
}

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'ai-factory-worktree-'))
  roots.push(root)
  git(root, ['init', '-b', 'main'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'test'])
  writeFileSync(join(root, 'shared.txt'), 'base\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'base'])
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('task worktree isolation boundaries', () => {
  it('keeps two same-repository tasks on independent branches and filesystems', () => {
    const source = repo()
    const root = getManagedWorktreeRoot(source)
    const first = join(root, '101')
    const second = join(root, '102')
    const base = git(source, ['rev-parse', 'HEAD'])
    git(source, ['worktree', 'add', '-b', 'ai-task/101', first, base])
    git(source, ['worktree', 'add', '-b', 'ai-task/102', second, base])
    writeFileSync(join(first, 'only-first.txt'), 'first')
    writeFileSync(join(second, 'only-second.txt'), 'second')
    assert.equal(existsSync(join(first, 'only-second.txt')), false)
    assert.equal(existsSync(join(second, 'only-first.txt')), false)
    assert.equal(readFileSync(join(source, 'shared.txt'), 'utf8'), 'base\n')
  })

  it('validates branch/base and rejects cleanup paths outside the exact managed target', () => {
    const source = repo()
    const worktree = join(getManagedWorktreeRoot(source), '201')
    const base = git(source, ['rev-parse', 'HEAD'])
    git(source, ['worktree', 'add', '-b', 'ai-task/201', worktree, base])
    const record: TaskWorktreeRecord = {
      taskId: '201', sourceProjectPath: source, worktreePath: worktree,
      branchName: 'ai-task/201', baseCommit: base, state: 'ready', estimatedBytes: 10,
      lastObservedBytes: 10, createdRequestId: 'test', createdAt: new Date(), updatedAt: new Date()
    }
    assert.equal(validateTaskWorktreeOnDisk(record).ok, true)
    assert.throws(
      () => taskWorktreeInternals.validateManagedTarget(source, join(source, 'src'), '201'),
      /outside the exact managed task path/
    )
  })

  it('counts checkout and observed bytes for pre-admission disk limits', () => {
    const source = repo()
    const base = git(source, ['rev-parse', 'HEAD'])
    assert.ok(taskWorktreeInternals.estimateCheckoutBytes(source, base) >= 5)
    assert.ok(taskWorktreeInternals.directoryBytes(source) >= 5)
  })
})
