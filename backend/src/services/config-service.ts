import { PATHS } from '../utils/paths';
import { readYamlFile } from '../utils/yaml';

interface ProjectYaml {
  projects: Array<{
    project_id: string;
    display_name: string;
    github_repo: string;
    repo_path: string;
    default_branch: string;
    tech_profile: Record<string, string>;
    workflow: {
      states: Record<string, { description: string }>;
      allowed_transitions: Array<{ from: string; to: string }>;
    };
  }>;
}

export function getProjects() {
  const yaml = readYamlFile<ProjectYaml>(PATHS.projectsConfig);
  return yaml.projects.map(p => ({
    project_id: p.project_id,
    display_name: p.display_name,
    github_repo: p.github_repo,
    default_branch: p.default_branch,
    tech_profile: p.tech_profile,
  }));
}

export function getProject(projectId: string) {
  const projects = getProjects();
  return projects.find(p => p.project_id === projectId) || null;
}

export function getAllowedTransitions(projectId: string) {
  const yaml = readYamlFile<ProjectYaml>(PATHS.projectsConfig);
  const project = yaml.projects.find(p => p.project_id === projectId);
  if (!project) return [];

  return project.workflow.allowed_transitions;
}
