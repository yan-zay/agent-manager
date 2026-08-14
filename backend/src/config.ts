import { PATHS } from './utils/paths'
import { readYamlFile } from './utils/yaml'

export interface ProjectConfig {
  project_id: string
  company: string
  project_name: string
  display_name: string
  github_repo: string
  repo_path: string
  default_branch: string
  max_dev_workers: number
  max_review_workers: number
  tech_profile: {
    language: string
    java_version: string
    framework: string
    build_tool: string
  }
}

interface ProjectsYaml {
  projects: ProjectConfig[]
}

export interface AppConfig {
  port: number
  host: string
  corsOrigin: string
  defaultProjectId: string
  mysql: {
    host: string
    port: number
    database: string
    user: string
    password: string
    connectionLimit: number
    queueLimit: number
    acquireTimeoutMs: number
  }
  projects: ProjectConfig[]
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1'
}

export function isAllowedLocalOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin)
    const normalized = origin.endsWith('/') ? origin.slice(0, -1) : origin
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      isLoopbackHost(parsed.hostname) &&
      !parsed.username &&
      !parsed.password &&
      normalized === parsed.origin
    )
  } catch {
    return false
  }
}

function loadMysqlConfig() {
  const host = process.env.AI_FACTORY_MYSQL_HOST
  const port = process.env.AI_FACTORY_MYSQL_PORT
  const database = process.env.AI_FACTORY_MYSQL_DATABASE
  const user = process.env.AI_FACTORY_MYSQL_USER
  const password = process.env.AI_FACTORY_MYSQL_PASSWORD

  if (!host || !port || !database || !user || !password) {
    throw new Error('Missing required MySQL environment variables. Check your env vars.')
  }

  return {
    host,
    port: parsePort(port, 'AI_FACTORY_MYSQL_PORT'),
    database,
    user,
    password,
    connectionLimit: parseBoundedInteger(
      process.env.AI_FACTORY_MYSQL_CONNECTION_LIMIT || '5',
      'AI_FACTORY_MYSQL_CONNECTION_LIMIT',
      1,
      100
    ),
    queueLimit: parseBoundedInteger(
      process.env.AI_FACTORY_MYSQL_QUEUE_LIMIT || '20',
      'AI_FACTORY_MYSQL_QUEUE_LIMIT',
      1,
      10_000
    ),
    acquireTimeoutMs: parseBoundedInteger(
      process.env.AI_FACTORY_MYSQL_ACQUIRE_TIMEOUT_MS || '5000',
      'AI_FACTORY_MYSQL_ACQUIRE_TIMEOUT_MS',
      100,
      300_000
    )
  }
}

export function parseBoundedInteger(
  value: string,
  name: string,
  minimum: number,
  maximum: number
): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`)
  }
  return parsed
}

export function parsePort(value: string, name: string): number {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be an integer between 1 and 65535`)
  }
  return port
}

export function loadProjectsConfig(): ProjectConfig[] {
  const yaml = readYamlFile<ProjectsYaml>(PATHS.projectsConfig)
  return yaml.projects
}

export function getDefaultProjectId(): string {
  const configured = process.env.AI_FACTORY_DEFAULT_PROJECT_ID
  if (configured) return configured

  const firstProject = loadProjectsConfig()[0]?.project_id
  if (!firstProject) {
    throw new Error('No projects configured. Check projects.yml.')
  }
  return firstProject
}

export function loadConfig(): AppConfig {
  const host = process.env.AI_FACTORY_MANAGER_HOST || 'localhost'
  if (!isLoopbackHost(host)) {
    throw new Error('AI_FACTORY_MANAGER_HOST must be a loopback host for this local-only service')
  }

  const corsOrigin = process.env.AI_FACTORY_CORS_ORIGIN || 'http://localhost:5173'
  if (!isAllowedLocalOrigin(corsOrigin)) {
    throw new Error('AI_FACTORY_CORS_ORIGIN must be a single loopback HTTP(S) origin')
  }

  return {
    port: parsePort(process.env.AI_FACTORY_MANAGER_PORT || '3001', 'AI_FACTORY_MANAGER_PORT'),
    host,
    corsOrigin,
    defaultProjectId: getDefaultProjectId(),
    mysql: loadMysqlConfig(),
    projects: loadProjectsConfig(),
  }
}
