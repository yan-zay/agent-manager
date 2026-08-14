import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import {
  canonicalizeProjectPath,
  isValidProjectPath,
  getAllowedProjectRoots
} from './paths.js'

test('isValidProjectPath', async t => {
  const allowedRoot = mkdtempSync(join(tmpdir(), 'ai-factory-allowed-root-'))
  const oldRoots = process.env.AI_FACTORY_PROJECT_ROOTS
  process.env.AI_FACTORY_PROJECT_ROOTS = allowedRoot
  try {
    await t.test('returns true for empty path (optional field)', () => {
      assert.equal(isValidProjectPath(''), true)
    })

    await t.test('returns true for path inside allowed root', () => {
      assert.equal(isValidProjectPath(join(allowedRoot, 'agent-manager')), true)
    })

    await t.test('returns true for allowed root itself', () => {
      assert.equal(isValidProjectPath(allowedRoot), true)
    })

    await t.test('returns false for path outside all roots', () => {
      assert.equal(isValidProjectPath(`${allowedRoot}-outside`), false)
    })

    await t.test('returns false for path traversal escaping root', () => {
      assert.equal(
        isValidProjectPath(
          `${allowedRoot}${sep}..${sep}outside${sep}passwd`
        ),
        false
      )
    })

    // 关键边界：startsWith 会误匹配，path.relative 必须拒绝
    await t.test('rejects prefix-similar path when root is specific', () => {
      assert.equal(isValidProjectPath(`${allowedRoot}-secret`), false)
      assert.equal(isValidProjectPath(join(allowedRoot, 'agent-manager')), true)
    })

    await t.test('resolves filesystem aliases before authorizing missing descendants', () => {
      const allowedAlias = `${allowedRoot}-alias`
      const outsideRoot = mkdtempSync(join(tmpdir(), 'ai-factory-outside-root-'))
      const escapeAlias = join(allowedRoot, 'escape')
      try {
        symlinkSync(
          allowedRoot,
          allowedAlias,
          process.platform === 'win32' ? 'junction' : 'dir'
        )
        symlinkSync(
          outsideRoot,
          escapeAlias,
          process.platform === 'win32' ? 'junction' : 'dir'
        )

        assert.equal(
          isValidProjectPath(join(allowedAlias, 'future-project')),
          true
        )
        assert.equal(
          canonicalizeProjectPath(join(allowedAlias, 'future-project')),
          canonicalizeProjectPath(join(allowedRoot, 'future-project'))
        )
        assert.equal(
          isValidProjectPath(join(escapeAlias, 'future-project')),
          false
        )
      } finally {
        rmSync(allowedAlias, { force: true })
        rmSync(escapeAlias, { force: true })
        rmSync(outsideRoot, { recursive: true, force: true })
      }
    })

    await t.test('rejects parent traversal before resolving a symlink prefix', () => {
      const outsideRoot = mkdtempSync(join(tmpdir(), 'ai-factory-outside-root-'))
      const escapeAlias = join(allowedRoot, 'escape-parent')
      try {
        symlinkSync(
          outsideRoot,
          escapeAlias,
          process.platform === 'win32' ? 'junction' : 'dir'
        )
        const traversalPath = `${escapeAlias}${sep}..${sep}future-project`
        assert.throws(
          () => canonicalizeProjectPath(traversalPath),
          /parent traversal components/
        )
        assert.equal(
          isValidProjectPath(traversalPath),
          false
        )
      } finally {
        rmSync(escapeAlias, { force: true })
        rmSync(outsideRoot, { recursive: true, force: true })
      }
    })

    await t.test('rejects missing descendants below a dangling filesystem alias', () => {
      const removedTarget = mkdtempSync(
        join(tmpdir(), 'ai-factory-removed-target-')
      )
      const danglingAlias = join(allowedRoot, 'dangling')
      try {
        symlinkSync(
          removedTarget,
          danglingAlias,
          process.platform === 'win32' ? 'junction' : 'dir'
        )
        rmSync(removedTarget, { recursive: true, force: true })
        assert.throws(() =>
          canonicalizeProjectPath(join(danglingAlias, 'future-project'))
        )
        assert.equal(
          isValidProjectPath(join(danglingAlias, 'future-project')),
          false
        )
      } finally {
        rmSync(danglingAlias, { force: true })
        rmSync(removedTarget, { recursive: true, force: true })
      }
    })

    await t.test('getAllowedProjectRoots respects env var', () => {
      const roots = [
        join(allowedRoot, 'a'),
        join(allowedRoot, 'b'),
        join(allowedRoot, 'c')
      ]
      process.env.AI_FACTORY_PROJECT_ROOTS = `${roots[0]},${roots[1]}, ,${roots[2]}`
      try {
        assert.deepEqual(getAllowedProjectRoots(), roots)
      } finally {
        process.env.AI_FACTORY_PROJECT_ROOTS = allowedRoot
      }
    })
  } finally {
    if (oldRoots === undefined) delete process.env.AI_FACTORY_PROJECT_ROOTS
    else process.env.AI_FACTORY_PROJECT_ROOTS = oldRoots
    rmSync(allowedRoot, { recursive: true, force: true })
  }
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
