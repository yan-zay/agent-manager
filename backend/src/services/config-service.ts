import { PATHS } from '../utils/paths'
import { readYamlFile } from '../utils/yaml'

interface ProjectYaml {
  projects: Array<{
    project_id: string
    display_name: string
    github_repo: string
    repo_path: string
    default_branch: string
    tech_profile: Record<string, string>
    workflow: {
      states: Record<string, { description: string }>
      allowed_transitions: Array<{ from: string; to: string }>
    }
  }>
}

// 配置缓存（5 分钟 TTL）
let cachedProjects: ProjectYaml['projects'] | null = null
let cacheTimestamp = 0
const CACHE_TTL_MS = 5 * 60 * 1000

/**
 * 获取所有项目配置
 *
 * 使用缓存避免每次都读取 YAML 文件
 */
export function getProjects() {
  const now = Date.now()
  if (cachedProjects && now - cacheTimestamp < CACHE_TTL_MS) {
    return cachedProjects.map(p => ({
      project_id: p.project_id,
      display_name: p.display_name,
      github_repo: p.github_repo,
      default_branch: p.default_branch,
      tech_profile: p.tech_profile,
    }))
  }

  const yaml = readYamlFile<ProjectYaml>(PATHS.projectsConfig)
  cachedProjects = yaml.projects
  cacheTimestamp = now

  return yaml.projects.map(p => ({
    project_id: p.project_id,
    display_name: p.display_name,
    github_repo: p.github_repo,
    default_branch: p.default_branch,
    tech_profile: p.tech_profile,
  }))
}

/**
 * 清除配置缓存（用于测试或强制刷新）
 */
export function clearConfigCache(): void {
  cachedProjects = null
  cacheTimestamp = 0
}

export function getProject(projectId: string) {
  const projects = getProjects()
  return projects.find(p => p.project_id === projectId) || null
}
