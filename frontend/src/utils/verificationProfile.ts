import type { TaskSession } from '../types/task.js'

type VerificationProfileTaskPath = Pick<
  TaskSession,
  'workspaceMode' | 'projectPath' | 'sourceProjectPath'
>

/**
 * Verification Profile belongs to the source repository. A managed worktree is
 * only the execution cwd and must never become a separate profile identity.
 */
export function getVerificationProfileProjectPath(
  task: VerificationProfileTaskPath | null | undefined
): string | null {
  if (!task) return null
  const projectPath =
    task.workspaceMode === 'worktree' ? task.sourceProjectPath : task.projectPath
  return projectPath && projectPath.trim().length > 0 ? projectPath : null
}
