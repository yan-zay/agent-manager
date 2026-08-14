import { describe, expect, it } from 'vitest'
import { getVerificationProfileProjectPath } from './verificationProfile.js'

describe('getVerificationProfileProjectPath', () => {
  it('uses the task project path for strict-branch and legacy tasks', () => {
    expect(
      getVerificationProfileProjectPath({
        workspaceMode: 'strict_branch',
        projectPath: 'D:/repo',
        sourceProjectPath: 'D:/ignored-source'
      })
    ).toBe('D:/repo')
    expect(
      getVerificationProfileProjectPath({ projectPath: 'D:/legacy-repo' })
    ).toBe('D:/legacy-repo')
  })

  it('uses only the source repository for worktree tasks and fails closed when it is absent', () => {
    expect(
      getVerificationProfileProjectPath({
        workspaceMode: 'worktree',
        projectPath: 'D:/managed-worktrees/task-42',
        sourceProjectPath: 'D:/source-repo'
      })
    ).toBe('D:/source-repo')
    expect(
      getVerificationProfileProjectPath({
        workspaceMode: 'worktree',
        projectPath: 'D:/managed-worktrees/task-42'
      })
    ).toBeNull()
  })
})
