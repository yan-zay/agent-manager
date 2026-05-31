import { PATHS } from './utils/paths';
import { readYamlFile } from './utils/yaml';

export interface ProjectConfig {
  project_id: string;
  company: string;
  project_name: string;
  display_name: string;
  github_repo: string;
  repo_path: string;
  default_branch: string;
  max_dev_workers: number;
  max_review_workers: number;
  tech_profile: {
    language: string;
    java_version: string;
    framework: string;
    build_tool: string;
  };
}

interface ProjectsYaml {
  projects: ProjectConfig[];
}

export interface AppConfig {
  port: number;
  host: string;
  defaultProjectId: string;
  mysql: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
  };
  projects: ProjectConfig[];
}

function loadMysqlConfig() {
  const host = process.env.AI_FACTORY_MYSQL_HOST;
  const port = process.env.AI_FACTORY_MYSQL_PORT;
  const database = process.env.AI_FACTORY_MYSQL_DATABASE;
  const user = process.env.AI_FACTORY_MYSQL_USER;
  const password = process.env.AI_FACTORY_MYSQL_PASSWORD;

  if (!host || !port || !database || !user || !password) {
    throw new Error('Missing required MySQL environment variables. Check your env vars.');
  }

  return { host, port: parseInt(port, 10), database, user, password };
}

export function loadProjectsConfig(): ProjectConfig[] {
  const yaml = readYamlFile<ProjectsYaml>(PATHS.projectsConfig);
  return yaml.projects;
}

export function getDefaultProjectId(): string {
  const configured = process.env.AI_FACTORY_DEFAULT_PROJECT_ID;
  if (configured) return configured;

  const firstProject = loadProjectsConfig()[0]?.project_id;
  if (!firstProject) {
    throw new Error('No projects configured. Check projects.yml.');
  }
  return firstProject;
}

export function loadConfig(): AppConfig {
  return {
    port: parseInt(process.env.AI_FACTORY_MANAGER_PORT || '3001', 10),
    host: process.env.AI_FACTORY_MANAGER_HOST || 'localhost',
    defaultProjectId: getDefaultProjectId(),
    mysql: loadMysqlConfig(),
    projects: loadProjectsConfig(),
  };
}
