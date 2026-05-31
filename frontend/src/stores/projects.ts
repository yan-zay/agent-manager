import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { useApi } from '../composables/useApi';

export interface ProjectInfo {
  project_id: string;
  display_name: string;
  github_repo: string;
  default_branch: string;
  tech_profile: Record<string, string>;
}

export const useProjectsStore = defineStore('projects', () => {
  const projects = ref<ProjectInfo[]>([]);
  const currentProjectId = ref(localStorage.getItem('ai_factory_manager.project_id') || '');
  const isLoading = ref(false);
  const error = ref<string | null>(null);
  const api = useApi();

  const projectOptions = computed(() =>
    projects.value.map(project => ({
      label: project.display_name || project.github_repo || project.project_id,
      value: project.project_id,
    }))
  );

  function setCurrentProjectId(projectId: string) {
    currentProjectId.value = projectId;
    if (projectId) {
      localStorage.setItem('ai_factory_manager.project_id', projectId);
    } else {
      localStorage.removeItem('ai_factory_manager.project_id');
    }
  }

  async function loadProjects() {
    isLoading.value = true;
    error.value = null;
    try {
      const res = await api.getProjects();
      if (res.success) {
        projects.value = (res.data as ProjectInfo[]) || [];
        if (projects.value.length > 0) {
          const hasCurrentProject = projects.value.some(project => project.project_id === currentProjectId.value);
          if (!hasCurrentProject) setCurrentProjectId(projects.value[0].project_id);
        } else {
          setCurrentProjectId('');
        }
      } else {
        error.value = res.error || 'Failed to load projects';
      }
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err);
    } finally {
      isLoading.value = false;
    }
  }

  return { projects, currentProjectId, projectOptions, isLoading, error, loadProjects, setCurrentProjectId };
});
