import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  canonicalizeProjectPath,
  isValidProjectPath,
  getAllowedProjectRoots
} from './paths.js'

test('isValidProjectPath', async t => {
  await t.test('returns true for empty path (optional field)', () => {
    assert.equal(isValidProjectPath(''), true)
  })

  await t.test('returns true for path inside allowed root', () => {
    assert.equal(isValidProjectPath('D:/WorkSpace/github/agent-manager'), true)
  })

  await t.test('returns true for allowed root itself', () => {
    assert.equal(isValidProjectPath('D:/WorkSpace/github'), true)
  })

  await t.test('returns false for path outside all roots', () => {
    assert.equal(isValidProjectPath('C:/Windows/System32'), false)
  })

  await t.test('returns false for path traversal escaping root', () => {
    // D:/WorkSpace/github/../../etc resolves to D:/etc — outside roots
    assert.equal(isValidProjectPath('D:/WorkSpace/github/../../etc/passwd'), false)
  })

  // 关键边界：startsWith 会误匹配，path.relative 必须拒绝
  await t.test('rejects prefix-similar path when root is specific', () => {
    const oldRoots = process.env.AI_FACTORY_PROJECT_ROOTS
    process.env.AI_FACTORY_PROJECT_ROOTS = 'D:/WorkSpace/github'
    try {
      // 旧 startsWith 实现会错误接受（"D:/WorkSpace/github-secret".startsWith("D:/WorkSpace/github")）
      assert.equal(isValidProjectPath('D:/WorkSpace/github-secret'), false)
      assert.equal(isValidProjectPath('D:/WorkSpace/github/agent-manager'), true)
    } finally {
      if (oldRoots === undefined) delete process.env.AI_FACTORY_PROJECT_ROOTS
      else process.env.AI_FACTORY_PROJECT_ROOTS = oldRoots
    }
  })

  await t.test('getAllowedProjectRoots respects env var', () => {
    const oldRoots = process.env.AI_FACTORY_PROJECT_ROOTS
    process.env.AI_FACTORY_PROJECT_ROOTS = 'D:/a,D:/b, ,D:/c'
    try {
      assert.deepEqual(getAllowedProjectRoots(), ['D:/a', 'D:/b', 'D:/c'])
    } finally {
      if (oldRoots === undefined) delete process.env.AI_FACTORY_PROJECT_ROOTS
      else process.env.AI_FACTORY_PROJECT_ROOTS = oldRoots
    }
  })
})

test('canonicalizeProjectPath collapses slash, case, and filesystem aliases', () => {
  const root = mkdtempSync(join(tmpdir(), 'ai-factory-canonical-path-'))
  const alias = `${root}-alias`
  try {
    symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir')
    assert.equal(canonicalizeProjectPath(alias), canonicalizeProjectPath(root))
    if (process.platform === 'win32') {
      assert.equal(
        canonicalizeProjectPath(root.replace(/\\/g, '/').toUpperCase()),
        canonicalizeProjectPath(root)
      )
    }
  } finally {
    if (process.platform === 'win32') rmSync(alias, { force: true })
    else unlinkSync(alias)
    rmSync(root, { recursive: true, force: true })
  }
})
