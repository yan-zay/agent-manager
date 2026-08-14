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
 * Existing paths are resolved through symlinks/junctions; missing paths retain a deterministic
 * absolute fallback. Windows paths are case-insensitive, so their key is folded to lower case.
 */
export function canonicalizeProjectPath(projectPath: string): string {
  const resolved = path.resolve(projectPath)
  let canonical = resolved
  try {
    canonical = fs.realpathSync.native(resolved)
  } catch {
    // Callers that require an existing repository validate existence separately. Keeping the
    // fallback deterministic prevents spelling-only aliases from producing independent keys.
  }
  canonical = path.normalize(canonical)
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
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
  const resolved = canonicalizeProjectPath(projectPath)
  return getAllowedProjectRoots().some(root => {
    const normalizedRoot = canonicalizeProjectPath(root)
    const rel = path.relative(normalizedRoot, resolved)
    // rel 不以 '..' 开头且不是绝对路径 => resolved 在 root 内或就是 root
    return !rel.startsWith('..') && !path.isAbsolute(rel)
  })
}
