import path from 'path'
import fs from 'fs'

const AI_FACTORY_ROOT = process.env.AI_FACTORY_ROOT || 'D:/WorkSpace/AI-Factory'

export const PATHS = {
  aiFactoryRoot: AI_FACTORY_ROOT,
  projectsConfig: path.join(AI_FACTORY_ROOT, 'control-plane/configs/projects.yml'),
  workspaceArtifactsDir: path.join(AI_FACTORY_ROOT, 'control-plane/artifacts/sha256'),
  logsDir: path.join(AI_FACTORY_ROOT, 'logs'),
} as const

/**
 * Stable repository identity used by every database key and lock boundary.
 * Existing path components are resolved through symlinks/junctions one at a time. Missing
 * descendants are appended only after their nearest existing ancestor has been resolved.
 * Windows paths are case-insensitive, so their key is folded to lower case.
 */
export function canonicalizeProjectPath(projectPath: string): string {
  if (hasParentPathComponent(projectPath)) {
    throw new Error('Project path must not contain parent traversal components')
  }

  const resolved = path.resolve(projectPath)
  const root = path.parse(resolved).root
  const segments = resolved
    .slice(root.length)
    .split(path.sep)
    .filter(Boolean)

  fs.lstatSync(root)
  let lexicalPrefix = root
  let canonicalPrefix = fs.realpathSync.native(root)
  for (let index = 0; index < segments.length; index += 1) {
    lexicalPrefix = path.join(lexicalPrefix, segments[index])
    try {
      // lstat observes a dangling symlink/junction itself instead of following it. realpath on
      // every existing component then resolves all supported reparse points or fails closed.
      fs.lstatSync(lexicalPrefix)
    } catch (error) {
      if (!isMissingPathError(error)) throw error
      const suffix = segments.slice(index)
      const canonical = path.normalize(path.resolve(canonicalPrefix, ...suffix))
      return process.platform === 'win32' ? canonical.toLowerCase() : canonical
    }
    canonicalPrefix = fs.realpathSync.native(lexicalPrefix)
  }

  const canonical = path.normalize(canonicalPrefix)
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

function hasParentPathComponent(projectPath: string): boolean {
  const withoutDrive = projectPath.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')
  return withoutDrive.split('/').some(component => component === '..')
}

function isMissingPathError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'
}

/**
 * 获取允许的项目根目录列表
 *
 * 从环境变量 AI_FACTORY_PROJECT_ROOTS 读取（逗号分隔），
 * 如果未设置则使用默认值
 */
export function getAllowedProjectRoots(): string[] {
  const envRoots = process.env.AI_FACTORY_PROJECT_ROOTS
  if (envRoots) {
    return envRoots
      .split(',')
      .map(r => r.trim())
      .filter(Boolean)
  }
  return ['D:/WorkSpace/github', 'D:/WorkSpace/projects', 'D:/WorkSpace']
}

/**
 * 验证项目路径是否在允许的目录范围内
 *
 * 用于防止路径遍历攻击，确保用户只能访问授权目录。
 * 使用 path.relative 判断边界，避免 startsWith 的前缀误匹配
 * （例如 root "D:/WorkSpace/github" 不应匹配 "D:/WorkSpace/github-secret"）。
 */
export function isValidProjectPath(projectPath?: string): boolean {
  if (!projectPath) return true // 可选字段
  if (hasParentPathComponent(projectPath)) return false
  try {
    const resolved = canonicalizeProjectPath(projectPath)
    return getAllowedProjectRoots().some(root => {
      const normalizedRoot = canonicalizeProjectPath(root)
      const rel = path.relative(normalizedRoot, resolved)
      // rel 不以 '..' 开头且不是绝对路径 => resolved 在 root 内或就是 root
      return !rel.startsWith('..') && !path.isAbsolute(rel)
    })
  } catch {
    return false
  }
}
