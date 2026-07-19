/**
 * 工作区路由
 *
 * 扫描本地项目目录，返回可用的项目列表
 * 支持搜索功能
 */

import { Router, Request, Response } from 'express'
import { execFile } from 'child_process'
import { promisify } from 'util'
import fs from 'fs'
import path from 'path'
import { success, error } from '../utils/result.js'
import { parseArgvCommand } from '../utils/command-parser.js'
import { isValidProjectPath, getAllowedProjectRoots } from '../utils/paths.js'
import { getErrorStatus, getSafeErrorMessage } from '../utils/http.js'

const execFileAsync = promisify(execFile)
const router = Router()

// ============================================================
// 工作区管理
// ============================================================

/**
 * GET /workspace/projects - 获取可用项目列表
 *
 * 扫描常见的项目目录，返回可用的项目列表
 * 支持搜索参数
 */
router.get('/projects', async (req: Request, res: Response) => {
  try {
    const searchParam = Array.isArray(req.query.search) ? req.query.search[0] : req.query.search
    if (searchParam !== undefined && typeof searchParam !== 'string') {
      res.status(400).json(error('search must be a string'))
      return
    }
    const search = searchParam?.trim() || ''
    if (search.length > 200) {
      res.status(400).json(error('search must be at most 200 characters'))
      return
    }
    const projects = await getAvailableProjects(search)
    res.json(success(projects))
  } catch (err: unknown) {
    res.status(getErrorStatus(err)).json(error(getSafeErrorMessage(err, '获取项目列表失败')))
  }
})

/**
 * GET /workspace/branches - 获取项目的 Git 分支列表
 *
 * 查询参数：
 * - path: 项目路径（必需）
 */
router.get('/branches', async (req: Request, res: Response) => {
  try {
    const projectPath = Array.isArray(req.query.path) ? req.query.path[0] : req.query.path

    if (typeof projectPath !== 'string' || !projectPath) {
      res.status(400).json(error('path parameter is required'))
      return
    }

    // 安全验证：防止路径遍历攻击
    if (!isValidProjectPath(projectPath)) {
      res.status(403).json(error('Path not allowed'))
      return
    }

    if (!fs.existsSync(projectPath)) {
      res.status(404).json(error('Project path not found'))
      return
    }

    const branches = await getGitBranches(projectPath)
    res.json(success(branches))
  } catch (err: unknown) {
    res.status(getErrorStatus(err)).json(error(getSafeErrorMessage(err, '获取分支列表失败')))
  }
})

/**
 * GET /workspace/validate - 验证工作区路径是否有效
 *
 * 查询参数：
 * - path: 工作区路径（必需）
 */
router.get('/validate', async (req: Request, res: Response) => {
  try {
    const workspacePath = Array.isArray(req.query.path) ? req.query.path[0] : req.query.path

    if (typeof workspacePath !== 'string' || !workspacePath) {
      res.status(400).json(error('path parameter is required'))
      return
    }

    // 安全验证：防止路径遍历攻击
    if (!isValidProjectPath(workspacePath)) {
      res.status(403).json(error('Path not allowed'))
      return
    }

    const validation = await validateWorkspace(workspacePath)
    res.json(success(validation))
  } catch (err: unknown) {
    res.status(getErrorStatus(err)).json(error(getSafeErrorMessage(err, '验证工作区失败')))
  }
})

// ============================================================
// 辅助函数
// ============================================================

/**
 * 获取可用的项目列表
 *
 * 扫描常见的项目目录，返回可用的项目列表
 * 支持搜索过滤
 */
async function getAvailableProjects(search: string = ''): Promise<
  Array<{
    name: string
    path: string
    isGitRepo: boolean
    currentBranch?: string
  }>
> {
  const projects: Array<{
    name: string
    path: string
    isGitRepo: boolean
    currentBranch?: string
  }> = []

  // 扫描项目目录（从共享配置读取）
  const scanDirs = getAllowedProjectRoots()

  for (const scanDir of scanDirs) {
    if (!fs.existsSync(scanDir)) continue

    try {
      const entries = fs.readdirSync(scanDir, { withFileTypes: true })

      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        if (entry.name.startsWith('.')) continue

        // 搜索过滤
        if (search && !entry.name.toLowerCase().includes(search.toLowerCase())) {
          continue
        }

        const fullPath = path.join(scanDir, entry.name)
        const isGitRepo = fs.existsSync(path.join(fullPath, '.git'))

        let currentBranch: string | undefined
        if (isGitRepo) {
          try {
            const { stdout } = await execFileAsync('git', ['branch', '--show-current'], {
              cwd: fullPath,
              encoding: 'utf8',
            })
            currentBranch = String(stdout).trim() || undefined
          } catch {
            // 获取失败
          }
        }

        projects.push({
          name: entry.name,
          path: fullPath,
          isGitRepo,
          currentBranch,
        })
      }
    } catch {
      // 忽略无法访问的目录
    }
  }

  return projects
}

/**
 * 获取 Git 分支列表
 */
async function getGitBranches(projectPath: string): Promise<{
  current: string
  local: string[]
  remote: string[]
  all: string[]
}> {
  try {
    // 检查是否是 Git 仓库
    const gitDir = path.join(projectPath, '.git')
    if (!fs.existsSync(gitDir)) {
      return { current: '', local: [], remote: [], all: [] }
    }

    // 获取当前分支
    let current = ''
    try {
      const { stdout } = await execFileAsync('git', ['branch', '--show-current'], {
        cwd: projectPath,
        encoding: 'utf8',
      })
      current = String(stdout).trim()
    } catch {
      // 可能不在分支上
    }

    // 获取本地分支
    let local: string[] = []
    try {
      const { stdout } = await execFileAsync('git', ['branch'], {
        cwd: projectPath,
        encoding: 'utf8',
      })
      local = String(stdout)
        .split('\n')
        .map(line => line.trim().replace(/^\*?\s*/, ''))
        .filter(branch => branch && !branch.includes('->'))
    } catch {
      // 获取失败
    }

    // 获取远程分支
    let remote: string[] = []
    try {
      const { stdout } = await execFileAsync('git', ['branch', '-r'], {
        cwd: projectPath,
        encoding: 'utf8',
      })
      remote = String(stdout)
        .split('\n')
        .map(line => line.trim())
        .filter(branch => branch && !branch.includes('->'))
        .map(branch => branch.replace(/^[^/]+\//, '')) // 移除远程名称前缀
    } catch {
      // 获取失败
    }

    // 去重并合并
    const uniqueLocal = [...new Set(local)]
    const uniqueRemote = [...new Set(remote)]
    const all = [...new Set([...uniqueLocal, ...uniqueRemote])]

    return {
      current,
      local: uniqueLocal,
      remote: uniqueRemote,
      all,
    }
  } catch {
    return { current: '', local: [], remote: [], all: [] }
  }
}

/**
 * 验证工作区路径是否有效
 */
async function validateWorkspace(workspacePath: string): Promise<{
  valid: boolean
  exists: boolean
  isDirectory: boolean
  isGitRepo: boolean
  isDirty?: boolean
  currentBranch?: string
  error?: string
}> {
  try {
    // 检查路径是否存在
    if (!fs.existsSync(workspacePath)) {
      return {
        valid: false,
        exists: false,
        isDirectory: false,
        isGitRepo: false,
        error: 'Directory does not exist',
      }
    }

    // 检查是否是目录
    const stat = fs.statSync(workspacePath)
    if (!stat.isDirectory()) {
      return {
        valid: false,
        exists: true,
        isDirectory: false,
        isGitRepo: false,
        error: 'Path is not a directory',
      }
    }

    // 检查是否是 Git 仓库
    const isGitRepo = fs.existsSync(path.join(workspacePath, '.git'))

    let currentBranch: string | undefined
    let isDirty: boolean | undefined
    if (isGitRepo) {
      try {
        const { stdout } = await execFileAsync('git', ['branch', '--show-current'], {
          cwd: workspacePath,
          encoding: 'utf8',
        })
        currentBranch = String(stdout).trim() || undefined
      } catch {
        // 获取失败
      }
      // 检测未提交的变更（脏区状态）
      try {
        const { stdout } = await execFileAsync('git', ['status', '--porcelain'], {
          cwd: workspacePath,
          timeout: 5000,
          encoding: 'utf8',
        })
        isDirty = String(stdout).trim().length > 0
      } catch {
        // 获取失败
      }
    }

    return {
      valid: true,
      exists: true,
      isDirectory: true,
      isGitRepo,
      isDirty,
      currentBranch,
    }
  } catch (err: unknown) {
    return {
      valid: false,
      exists: false,
      isDirectory: false,
      isGitRepo: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

// ============================================================
// Verification Profile
// ============================================================

import { query as dbQuery, execute as dbExecute } from '../db.js'

export interface VerificationCommand {
  name: string
  command: string
  required: boolean
  timeout: number
}

export interface VerificationProfile {
  projectPath: string
  name: string
  commands: VerificationCommand[]
}

function isVerificationObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function getVerificationCommandsValidationError(value: unknown): string | null {
  if (!Array.isArray(value)) return 'commands must be an array'
  if (value.length > 20) return 'commands must contain at most 20 entries'
  for (const command of value) {
    if (!isVerificationObject(command)) return 'Each command must be an object'
    if (typeof command.name !== 'string' || !command.name.trim() || command.name.length > 100) {
      return 'Each command name must be a non-empty string of at most 100 characters'
    }
    if (
      typeof command.command !== 'string' ||
      !command.command.trim() ||
      command.command.length > 1000
    ) {
      return 'Each command must be a non-empty string of at most 1000 characters'
    }
    if (
      command.timeout !== undefined &&
      (!Number.isInteger(command.timeout) ||
        Number(command.timeout) < 1000 ||
        Number(command.timeout) > 600000)
    ) {
      return 'Command timeout must be an integer between 1000 and 600000 milliseconds'
    }
    if (command.required !== undefined && typeof command.required !== 'boolean') {
      return 'Command required must be boolean'
    }
    try {
      parseArgvCommand(command.command)
    } catch (err: unknown) {
      return err instanceof Error ? err.message : 'Invalid verification command'
    }
  }
  return null
}

/**
 * GET /workspace/verification?path=xxx - 获取项目的验证配置
 */
router.get('/verification', async (req: Request, res: Response) => {
  try {
    const projectPath = Array.isArray(req.query.path) ? req.query.path[0] : req.query.path
    if (typeof projectPath !== 'string' || !projectPath) {
      res.status(400).json(error('path parameter is required'))
      return
    }
    if (!isValidProjectPath(projectPath)) {
      res.status(403).json(error('Path not allowed'))
      return
    }

    const rows = await dbQuery<{
      project_path: string
      name: string
      commands: string
    }>('SELECT project_path, name, commands FROM verification_profiles WHERE project_path = ?', [
      projectPath,
    ])

    if (rows.length === 0) {
      // 返回默认配置（自动检测）
      res.json(success(null))
      return
    }

    const commands =
      typeof rows[0].commands === 'string' ? JSON.parse(rows[0].commands || '[]') : rows[0].commands
    const validationError = getVerificationCommandsValidationError(commands)
    if (validationError)
      throw new Error(`Stored verification profile is invalid: ${validationError}`)
    res.json(success({ projectPath: rows[0].project_path, name: rows[0].name, commands }))
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to get verification profile')))
  }
})

/**
 * PUT /workspace/verification - 更新项目的验证配置
 */
router.put('/verification', async (req: Request, res: Response) => {
  try {
    if (!isVerificationObject(req.body)) {
      res.status(400).json(error('Request body must be an object'))
      return
    }
    const body = req.body as {
      projectPath: string
      name?: string
      commands: VerificationCommand[]
    }

    if (
      typeof body.projectPath !== 'string' ||
      !body.projectPath.trim() ||
      !Array.isArray(body.commands)
    ) {
      res.status(400).json(error('projectPath and commands[] are required'))
      return
    }
    if (body.name !== undefined && (typeof body.name !== 'string' || body.name.length > 255)) {
      res.status(400).json(error('name must be a string of at most 255 characters'))
      return
    }
    if (!isValidProjectPath(body.projectPath)) {
      res.status(403).json(error('Path not allowed'))
      return
    }

    const validationError = getVerificationCommandsValidationError(body.commands)
    if (validationError) {
      res.status(400).json(error(validationError))
      return
    }
    const commands = body.commands.map(command => ({
      name: command.name.trim(),
      command: command.command.trim(),
      required: command.required ?? true,
      timeout: command.timeout ?? 120000,
    }))

    await dbExecute(
      `INSERT INTO verification_profiles (project_path, name, commands)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), commands = VALUES(commands), updated_at = UTC_TIMESTAMP()`,
      [body.projectPath, body.name || 'Default', JSON.stringify(commands)]
    )

    res.json(
      success({
        projectPath: body.projectPath,
        name: body.name || 'Default',
        commands,
      })
    )
  } catch (err: unknown) {
    res.status(500).json(error(getSafeErrorMessage(err, 'Failed to save verification profile')))
  }
})

export default router
