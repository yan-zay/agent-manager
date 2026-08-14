/**
 * Git 操作服务
 *
 * 严格分支模式的核心：真实切换/创建/验证分支、记录基准 commit、支持回滚。
 * 所有 git 操作使用 execFileSync，不使用 shell 字符串拼接，防止注入。
 */

import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'

// ============================================================
// 内部工具函数
// ============================================================

/** 安全执行 git 命令，失败时返回 null */
function safeGit(projectPath: string, args: string[], timeout: number = 5000): string | null {
  try {
    return execFileSync('git', args, {
      cwd: projectPath,
      encoding: 'utf-8',
      timeout,
      stdio: 'pipe',
      windowsHide: true,
      // 设置环境防止 git 打开交互式编辑器
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_PAGER: 'cat',
      },
    }).trim()
  } catch {
    return null
  }
}

/** 执行 git 命令，失败时抛出异常 */
function git(projectPath: string, args: string[], timeout: number = 10000): string {
  return execFileSync('git', args, {
    cwd: projectPath,
    encoding: 'utf-8',
    timeout,
    stdio: 'pipe',
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_PAGER: 'cat',
    },
  }).trim()
}

// ============================================================
// 类型
// ============================================================

export interface GitStatus {
  /** 当前分支名 */
  branch: string
  /** 当前 HEAD commit SHA（完整格式） */
  headCommit: string
  /** 工作区是否有未提交的变更 */
  isDirty: boolean
  /** 未提交变更的文件列表（git status --porcelain 输出） */
  dirtyFiles: string
  /** 是否是 Git 仓库 */
  isRepo: boolean
}

export interface BranchResult {
  /** 操作是否成功 */
  success: boolean
  /** 当前所在分支 */
  currentBranch: string
  /** 当前 HEAD commit SHA */
  headCommit: string
  /** 错误信息 */
  error?: string
}

// ============================================================
// 核心操作
// ============================================================

/**
 * 获取 Git 仓库状态。
 * 如果目标目录不是 Git 仓库，返回 isRepo=false。
 */
export function getGitStatus(projectPath: string): GitStatus {
  const gitDir = join(projectPath, '.git')
  if (!existsSync(gitDir)) {
    return { branch: '', headCommit: '', isDirty: false, dirtyFiles: '', isRepo: false }
  }

  const branch = safeGit(projectPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const headCommit = safeGit(projectPath, ['rev-parse', 'HEAD'])
  const dirtyFiles = safeGit(projectPath, ['status', '--porcelain'])

  if (branch === null || headCommit === null) {
    return { branch: '', headCommit: '', isDirty: false, dirtyFiles: '', isRepo: false }
  }

  return {
    branch,
    headCommit,
    isDirty: (dirtyFiles || '').length > 0,
    dirtyFiles: dirtyFiles || '',
    isRepo: true,
  }
}

/**
 * 校验当前工作区是否处于指定任务分支。
 * 用于 commit/rollback 前的安全检查。
 */
export function verifyTaskBranch(
  projectPath: string,
  taskId: string,
  baseCommit?: string
): { ok: boolean; currentBranch: string; expectedBranch: string; error?: string } {
  const expectedBranch = `ai-task/${taskId}`
  const status = getGitStatus(projectPath)

  if (!status.isRepo) {
    return { ok: false, currentBranch: '', expectedBranch, error: '目标项目不是 Git 仓库' }
  }

  if (status.branch !== expectedBranch) {
    return {
      ok: false,
      currentBranch: status.branch,
      expectedBranch,
      error: `当前分支为 ${status.branch}，预期为 ${expectedBranch}。请勿在非任务分支上执行此操作。`,
    }
  }

  if (baseCommit !== undefined) {
    const isDescendant = safeGit(projectPath, ['merge-base', '--is-ancestor', baseCommit, 'HEAD'])
    if (isDescendant === null) {
      return {
        ok: false,
        currentBranch: status.branch,
        expectedBranch,
        error: `任务分支 HEAD 不是基准 commit ${baseCommit} 的后代，拒绝继续操作。`,
      }
    }
  }

  return { ok: true, currentBranch: status.branch, expectedBranch }
}

/**
 * 为任务创建并切换到独立任务分支。
 *
 * 分支命名规则：`ai-task/{taskId}`
 * 如果分支已存在且与 baseCommit 一致 → 直接切换
 * 如果分支已存在但与 baseCommit 不一致 → 报错（防止覆盖其他人的工作）
 * 如果分支不存在 → 从 baseCommit 创建并切换
 */
export function checkoutTaskBranch(
  projectPath: string,
  taskId: string,
  baseCommit: string
): BranchResult {
  const branchName = `ai-task/${taskId}`

  const status = getGitStatus(projectPath)
  if (!status.isRepo) {
    return {
      success: false,
      currentBranch: '',
      headCommit: '',
      error: '目标项目不是 Git 仓库',
    }
  }

  if (!isValidBranchName(branchName)) {
    return {
      success: false,
      currentBranch: status.branch,
      headCommit: status.headCommit,
      error: `无效的任务分支名: ${branchName}`
    }
  }

  if (status.isDirty && status.branch !== branchName) {
    return {
      success: false,
      currentBranch: status.branch,
      headCommit: status.headCommit,
      error: '工作区存在未提交变更，拒绝在切换任务分支前修改当前 Git 状态'
    }
  }

  // 检查分支是否已存在
  let branchExists = false
  const verifyResult = safeGit(projectPath, ['rev-parse', '--verify', branchName])
  if (verifyResult !== null) {
    branchExists = true
  }

  if (branchExists) {
    // 任务分支允许已有任务提交，但必须包含记录的 baseCommit。
    const branchHead = safeGit(projectPath, ['rev-parse', branchName])
    if (branchHead === null) {
      return {
        success: false,
        currentBranch: branchName,
        headCommit: '',
        error: `无法验证任务分支 ${branchName} 的状态`,
      }
    }
    const containsBase = safeGit(projectPath, [
      'merge-base',
      '--is-ancestor',
      baseCommit,
      branchName
    ])
    if (containsBase === null) {
      return {
        success: false,
        currentBranch: branchName,
        headCommit: branchHead,
        error: `任务分支 ${branchName} 已存在但不包含基准 commit (${baseCommit})，请手动处理`
      }
    }
  }

  // 创建或切换到任务分支
  try {
    if (branchExists && status.branch !== branchName) {
      git(projectPath, ['checkout', branchName])
    } else {
      git(projectPath, ['checkout', '-b', branchName, baseCommit])
    }

    const newHead = safeGit(projectPath, ['rev-parse', 'HEAD'])
    return {
      success: true,
      currentBranch: branchName,
      headCommit: newHead || '',
    }
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : String(error)
    return {
      success: false,
      currentBranch: status.branch,
      headCommit: status.headCommit,
      error: `切换分支失败: ${errMsg}`,
    }
  }
}

/**
 * 回滚到基准 commit（硬重置）。
 * 警告：这会丢弃任务分支上的所有未提交变更。
 * 调用方必须先通过 verifyTaskBranch 确认当前分支正确。
 */
export function rollbackToBase(
  projectPath: string,
  baseCommit: string,
  cleanUntracked: boolean = false
): BranchResult {
  const status = getGitStatus(projectPath)
  if (!status.isRepo) {
    return {
      success: false,
      currentBranch: '',
      headCommit: '',
      error: '目标项目不是 Git 仓库',
    }
  }

  try {
    // 尝试 fetch baseCommit（shallow clone 可能缺少历史）
    // execFileSync 在失败时抛异常，catch 忽略即可（baseCommit 可能在本地存在）
    try {
      execFileSync('git', ['fetch', '--depth=100', 'origin', baseCommit], {
        cwd: projectPath,
        encoding: 'utf-8',
        timeout: 30000,
        stdio: 'pipe',
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      })
    } catch {
      // fetch 失败可忽略，baseCommit 可能已在本地
    }

    git(projectPath, ['reset', '--hard', baseCommit])
    if (cleanUntracked) git(projectPath, ['clean', '-fd'])

    const newHead = safeGit(projectPath, ['rev-parse', 'HEAD'])
    return {
      success: true,
      currentBranch: status.branch,
      headCommit: newHead || '',
    }
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : String(error)
    return {
      success: false,
      currentBranch: status.branch,
      headCommit: status.headCommit,
      error: `回滚失败: ${errMsg}`,
    }
  }
}

/**
 * 提交任务分支上的所有变更。
 * 调用方必须先通过 verifyTaskBranch 确认当前分支正确。
 */
export function commitChanges(projectPath: string, message: string): BranchResult {
  const status = getGitStatus(projectPath)
  if (!status.isRepo) {
    return {
      success: false,
      currentBranch: '',
      headCommit: '',
      error: '目标项目不是 Git 仓库',
    }
  }

  if (!status.isDirty) {
    return {
      success: false,
      currentBranch: status.branch,
      headCommit: status.headCommit,
      error: '工作区没有待提交的变更',
    }
  }

  try {
    git(projectPath, ['add', '-A'])
    git(projectPath, ['commit', '-m', message])

    const newHead = safeGit(projectPath, ['rev-parse', 'HEAD'])
    return {
      success: true,
      currentBranch: status.branch,
      headCommit: newHead || '',
    }
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : String(error)
    return {
      success: false,
      currentBranch: status.branch,
      headCommit: status.headCommit,
      error: `提交失败: ${errMsg}`,
    }
  }
}

/**
 * 切换到指定分支。
 */
export function checkoutBranch(projectPath: string, branchName: string): BranchResult {
  const status = getGitStatus(projectPath)
  if (!status.isRepo) {
    return { success: false, currentBranch: '', headCommit: '', error: '目标项目不是 Git 仓库' }
  }

  if (!isValidBranchName(branchName)) {
    return {
      success: false,
      currentBranch: status.branch,
      headCommit: status.headCommit,
      error: `无效的 Git 分支名: ${branchName}`
    }
  }

  // A failed preflight must not have the side effect of moving the user's checkout.
  if (status.isDirty && status.branch !== branchName) {
    return {
      success: false,
      currentBranch: status.branch,
      headCommit: status.headCommit,
      error: '工作区存在未提交变更，拒绝切换分支'
    }
  }

  try {
    if (status.branch !== branchName) git(projectPath, ['checkout', branchName])
    const newHead = safeGit(projectPath, ['rev-parse', 'HEAD'])
    return { success: true, currentBranch: branchName, headCommit: newHead || '' }
  } catch (error: unknown) {
    const errMsg = error instanceof Error ? error.message : String(error)
    return {
      success: false,
      currentBranch: status.branch,
      headCommit: status.headCommit,
      error: errMsg,
    }
  }
}

/**
 * 记录当前 HEAD commit（用作 baseCommit）。
 */
export function getCurrentCommit(projectPath: string): string | null {
  return safeGit(projectPath, ['rev-parse', 'HEAD'])
}

/** Validate user-provided branch names without interpreting them as git options. */
export function isValidBranchName(branchName: string): boolean {
  if (!branchName || branchName.startsWith('-')) return false
  return safeGit(process.cwd(), ['check-ref-format', '--branch', branchName]) !== null
}

/**
 * 生成任务分支名。
 */
export function getTaskBranchName(taskId: string): string {
  return `ai-task/${taskId}`
}
