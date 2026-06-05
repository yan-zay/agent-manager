<template>
  <div>
    <div class="page-header">
      <h1>Project Configuration Center</h1>
      <n-space>
        <n-button @click="$router.push('/settings')">Back to Settings</n-button>
      </n-space>
    </div>

    <n-spin :show="loading">
      <n-alert v-if="pageError" type="error" style="margin-bottom:16px" closable @close="pageError = null">
        {{ pageError }}
      </n-alert>

      <n-alert v-if="validationErrors.length > 0" type="warning" title="Validation Errors" style="margin-bottom:16px">
        <ul style="margin:0;padding-left:20px">
          <li v-for="(err, i) in validationErrors" :key="i">{{ err }}</li>
        </ul>
      </n-alert>

      <n-alert v-if="saveSuccess" type="success" style="margin-bottom:16px" closable @close="saveSuccess = false">
        Configuration saved successfully.
      </n-alert>

      <!-- Project Selector -->
      <n-card title="Project" size="small" style="margin-bottom:16px">
        <n-space align="center" style="margin-bottom:12px">
          <n-select
            v-model:value="selectedProjectId"
            :options="projectOptions"
            placeholder="Select a project"
            style="width:300px"
            @update:value="handleProjectChange"
          />
          <n-button type="primary" @click="handleAddProject">Add Project</n-button>
        </n-space>

        <n-form label-placement="left" label-width="180">
          <n-form-item label="GitHub Owner">
            <n-input v-model:value="config.project.github_owner" placeholder="e.g., yan-zay" style="width:300px" />
          </n-form-item>
          <n-form-item label="GitHub Repo">
            <n-input v-model:value="config.project.github_repo" placeholder="e.g., zay-test-spring-boot" style="width:300px" />
          </n-form-item>
          <n-form-item label="Local Repo Path">
            <n-input v-model:value="config.project.local_repo_path" placeholder="e.g., D:/WorkSpace/github/zay-test-spring-boot" style="width:400px" />
          </n-form-item>
          <n-form-item label="Default Branch">
            <n-input v-model:value="config.project.default_branch" placeholder="master" style="width:200px" />
          </n-form-item>
        </n-form>
      </n-card>

      <!-- Dispatcher Section -->
      <n-card title="Dispatcher" size="small" style="margin-bottom:16px">
        <n-form label-placement="left" label-width="180">
          <n-form-item label="Interval (seconds)">
            <n-input-number v-model:value="config.dispatcher.interval_seconds" :min="5" :max="3600" style="width:200px" />
          </n-form-item>
          <n-form-item label="Dry Run">
            <n-switch v-model:value="config.dispatcher.dry_run" />
          </n-form-item>
          <n-form-item label="Auto Start">
            <n-switch v-model:value="config.dispatcher.auto_start" />
          </n-form-item>
        </n-form>
      </n-card>

      <!-- Workers Section -->
      <n-card title="Workers" size="small" style="margin-bottom:16px">
        <n-form label-placement="left" label-width="180">
          <n-form-item label="B Worker Count">
            <n-input-number v-model:value="config.workers.b_count" :min="0" :max="10" style="width:200px" />
          </n-form-item>
          <n-form-item label="C Worker Count">
            <n-input-number v-model:value="config.workers.c_count" :min="0" :max="10" style="width:200px" />
          </n-form-item>
          <n-form-item label="Claim TTL (seconds)">
            <n-input-number v-model:value="config.workers.claim_ttl_seconds" :min="60" :max="86400" style="width:200px" />
          </n-form-item>
          <n-form-item label="Max Attempts">
            <n-input-number v-model:value="config.workers.max_attempts" :min="1" :max="10" style="width:200px" />
          </n-form-item>
          <n-form-item label="Restart on Crash">
            <n-switch v-model:value="config.workers.restart_on_crash" />
          </n-form-item>
          <n-form-item label="Max Restart Attempts">
            <n-input-number v-model:value="config.workers.max_restart_attempts" :min="0" :max="5" style="width:200px" />
          </n-form-item>
        </n-form>
      </n-card>

      <!-- GitHub Section -->
      <n-card title="GitHub" size="small" style="margin-bottom:16px">
        <n-form label-placement="left" label-width="180">
          <n-form-item label="Rate Limit Threshold">
            <n-input-number v-model:value="config.github.rate_limit_threshold" :min="10" :max="5000" style="width:200px" />
          </n-form-item>
          <n-form-item label="Retry Max">
            <n-input-number v-model:value="config.github.retry_max" :min="0" :max="5" style="width:200px" />
          </n-form-item>
          <n-form-item label="Retry Backoff (ms)">
            <n-input-number v-model:value="config.github.retry_backoff_ms" :min="100" :max="30000" style="width:200px" />
          </n-form-item>
        </n-form>
      </n-card>

      <!-- Services Section -->
      <n-card title="Services" size="small" style="margin-bottom:16px">
        <n-text depth="3" style="display:block;margin-bottom:12px">Toggle which dispatcher services are active for this project.</n-text>
        <n-form label-placement="left" label-width="200">
          <n-form-item label="GitHub Issue Sync">
            <n-switch v-model:value="config.services.github_sync" />
          </n-form-item>
          <n-form-item label="Label Sync">
            <n-switch v-model:value="config.services.label_sync" />
          </n-form-item>
          <n-form-item label="Claim Recovery">
            <n-switch v-model:value="config.services.claim_recovery" />
          </n-form-item>
          <n-form-item label="Changes Recovery">
            <n-switch v-model:value="config.services.changes_recovery" />
          </n-form-item>
          <n-form-item label="Merge Sync">
            <n-switch v-model:value="config.services.merge_sync" />
          </n-form-item>
          <n-form-item label="Worker Supervisor">
            <n-switch v-model:value="config.services.worker_supervisor" />
          </n-form-item>
        </n-form>
      </n-card>

      <!-- Alerts Section -->
      <n-card title="Alerts" size="small" style="margin-bottom:16px">
        <n-form label-placement="left" label-width="240">
          <n-form-item label="Stuck Issue Threshold (min)">
            <n-input-number v-model:value="config.alerts.stuck_issue_threshold_minutes" :min="5" :max="1440" style="width:200px" />
          </n-form-item>
          <n-form-item label="Heartbeat Timeout (min)">
            <n-input-number v-model:value="config.alerts.heartbeat_timeout_minutes" :min="1" :max="60" style="width:200px" />
          </n-form-item>
          <n-form-item label="Max Open Alerts">
            <n-input-number v-model:value="config.alerts.max_open_alerts" :min="10" :max="1000" style="width:200px" />
          </n-form-item>
        </n-form>
      </n-card>

      <!-- Safety Section -->
      <n-card title="Safety" size="small" style="margin-bottom:16px">
        <n-form label-placement="left" label-width="180">
          <n-form-item label="Require Manual Start">
            <n-switch v-model:value="config.safety.require_manual_start" />
          </n-form-item>
          <n-form-item label="Allow Real Run">
            <n-switch v-model:value="config.safety.allow_real_run" />
          </n-form-item>
        </n-form>
      </n-card>

      <!-- Action Buttons -->
      <n-space style="margin-bottom:16px">
        <n-button type="info" :loading="validating" @click="handleValidate">Validate</n-button>
        <n-button type="primary" :loading="saving" :disabled="validationErrors.length > 0" @click="handleSave">Save</n-button>
        <n-button type="warning" :loading="resetting" @click="handleReset">Reset to Defaults</n-button>
        <n-button @click="handleExport">Export JSON</n-button>
        <n-button @click="showEffectiveConfig = !showEffectiveConfig">
          {{ showEffectiveConfig ? 'Hide' : 'Show' }} Effective Config
        </n-button>
      </n-space>

      <!-- Effective Config Viewer -->
      <n-card v-if="showEffectiveConfig" title="Effective Config (merged with defaults)" size="small" style="margin-bottom:16px">
        <n-spin :show="loadingEffective">
          <n-code :code="effectiveConfigJson" language="json" />
        </n-spin>
      </n-card>

      <!-- Saved Projects List -->
      <n-card title="Saved Configurations" size="small" style="margin-bottom:16px">
        <n-data-table
          :columns="savedColumns"
          :data="savedConfigs"
          :bordered="false"
          size="small"
          max-height="300"
        />
      </n-card>
    </n-spin>

    <!-- Add Project Modal -->
    <n-modal v-model:show="showAddModal" preset="dialog" title="Add New Project" positive-text="Create" negative-text="Cancel" @positive-click="confirmAddProject">
      <n-form label-placement="left" label-width="120">
        <n-form-item label="Project ID">
          <n-input v-model:value="newProjectId" placeholder="e.g., my-project" />
        </n-form-item>
      </n-form>
    </n-modal>
  </div>
</template>

<script setup lang="ts">
import { computed, h, onMounted, reactive, ref, watch } from 'vue';
import { NButton, NSpace } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import { useApi } from '../composables/useApi';
import { useProjectsStore } from '../stores/projects';

interface ProjectSectionConfig {
  github_owner: string;
  github_repo: string;
  local_repo_path: string;
  default_branch: string;
}

interface DispatcherSectionConfig {
  interval_seconds: number;
  dry_run: boolean;
  auto_start: boolean;
}

interface WorkersSectionConfig {
  b_count: number;
  c_count: number;
  claim_ttl_seconds: number;
  max_attempts: number;
  restart_on_crash: boolean;
  max_restart_attempts: number;
}

interface GitHubSectionConfig {
  rate_limit_threshold: number;
  retry_max: number;
  retry_backoff_ms: number;
}

interface ServicesSectionConfig {
  github_sync: boolean;
  label_sync: boolean;
  claim_recovery: boolean;
  changes_recovery: boolean;
  merge_sync: boolean;
  worker_supervisor: boolean;
}

interface AlertsSectionConfig {
  stuck_issue_threshold_minutes: number;
  heartbeat_timeout_minutes: number;
  max_open_alerts: number;
}

interface SafetySectionConfig {
  require_manual_start: boolean;
  allow_real_run: boolean;
}

interface FullProjectConfig {
  project: ProjectSectionConfig;
  dispatcher: DispatcherSectionConfig;
  workers: WorkersSectionConfig;
  github: GitHubSectionConfig;
  services: ServicesSectionConfig;
  alerts: AlertsSectionConfig;
  safety: SafetySectionConfig;
}

interface SavedConfigRow {
  project_id: string;
  config: FullProjectConfig;
}

function createDefaultConfig(): FullProjectConfig {
  return {
    project: {
      github_owner: '',
      github_repo: '',
      local_repo_path: '',
      default_branch: 'master',
    },
    dispatcher: {
      interval_seconds: 30,
      dry_run: false,
      auto_start: false,
    },
    workers: {
      b_count: 1,
      c_count: 1,
      claim_ttl_seconds: 300,
      max_attempts: 3,
      restart_on_crash: false,
      max_restart_attempts: 2,
    },
    github: {
      rate_limit_threshold: 100,
      retry_max: 2,
      retry_backoff_ms: 500,
    },
    services: {
      github_sync: true,
      label_sync: true,
      claim_recovery: true,
      changes_recovery: true,
      merge_sync: true,
      worker_supervisor: true,
    },
    alerts: {
      stuck_issue_threshold_minutes: 60,
      heartbeat_timeout_minutes: 5,
      max_open_alerts: 100,
    },
    safety: {
      require_manual_start: true,
      allow_real_run: true,
    },
  };
}

const api = useApi();
const projectsStore = useProjectsStore();

const loading = ref(false);
const saving = ref(false);
const validating = ref(false);
const resetting = ref(false);
const pageError = ref<string | null>(null);
const validationErrors = ref<string[]>([]);
const saveSuccess = ref(false);
const showEffectiveConfig = ref(false);
const loadingEffective = ref(false);
const effectiveConfigJson = ref('');
const showAddModal = ref(false);
const newProjectId = ref('');
const savedConfigs = ref<SavedConfigRow[]>([]);

const selectedProjectId = ref(projectsStore.currentProjectId || '');

const projectOptions = computed(() => {
  const ids = new Set(savedConfigs.value.map(r => r.project_id));
  // Add current projects store projects too
  for (const p of projectsStore.projects) {
    ids.add(p.project_id);
  }
  return Array.from(ids).map(id => ({ label: id, value: id }));
});

const config = reactive<FullProjectConfig>(createDefaultConfig());

const savedColumns: DataTableColumns<SavedConfigRow> = [
  { title: 'Project ID', key: 'project_id', width: 200 },
  {
    title: 'GitHub Repo',
    key: 'config',
    width: 250,
    render: (row) => row.config.project.github_repo || '-',
  },
  {
    title: 'Services',
    key: 'config',
    width: 300,
    render: (row) => {
      const s = row.config.services;
      const active = Object.entries(s).filter(([, v]) => v).map(([k]) => k);
      return active.length > 0 ? active.join(', ') : 'none';
    },
  },
  {
    title: 'Actions',
    key: 'actions',
    width: 180,
    render: (row) =>
      h(NSpace, { size: 'small' }, () => [
        h(NButton, {
          size: 'tiny',
          type: 'primary',
          onClick: () => handleLoadSavedConfig(row.project_id),
        }, () => 'Load'),
        h(NButton, {
          size: 'tiny',
          type: 'error',
          onClick: () => handleDeleteSavedConfig(row.project_id),
        }, () => 'Delete'),
      ]),
  },
];

function applyConfig(data: FullProjectConfig) {
  const defaults = createDefaultConfig();
  const merged = {
    project: { ...defaults.project, ...(data.project || {}) },
    dispatcher: { ...defaults.dispatcher, ...(data.dispatcher || {}) },
    workers: { ...defaults.workers, ...(data.workers || {}) },
    github: { ...defaults.github, ...(data.github || {}) },
    services: { ...defaults.services, ...(data.services || {}) },
    alerts: { ...defaults.alerts, ...(data.alerts || {}) },
    safety: { ...defaults.safety, ...(data.safety || {}) },
  };
  Object.assign(config.project, merged.project);
  Object.assign(config.dispatcher, merged.dispatcher);
  Object.assign(config.workers, merged.workers);
  Object.assign(config.github, merged.github);
  Object.assign(config.services, merged.services);
  Object.assign(config.alerts, merged.alerts);
  Object.assign(config.safety, merged.safety);
}

function handleProjectChange(projectId: string) {
  selectedProjectId.value = projectId;
  projectsStore.setCurrentProjectId(projectId);
  loadConfig();
}

function handleAddProject() {
  newProjectId.value = '';
  showAddModal.value = true;
}

function confirmAddProject() {
  const id = newProjectId.value.trim();
  if (!id) return;
  selectedProjectId.value = id;
  projectsStore.setCurrentProjectId(id);
  applyConfig(createDefaultConfig());
  showAddModal.value = false;
}

async function loadConfig() {
  if (!selectedProjectId.value) return;
  loading.value = true;
  pageError.value = null;
  try {
    const res = await api.getProjectConfig(selectedProjectId.value);
    if (res.success && res.data) {
      applyConfig(res.data as FullProjectConfig);
    } else {
      pageError.value = res.error || 'Failed to load config';
    }
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

async function loadSavedConfigs() {
  try {
    const res = await api.listProjectConfigs();
    if (res.success && Array.isArray(res.data)) {
      savedConfigs.value = res.data as SavedConfigRow[];
    }
  } catch { /* non-fatal */ }
}

async function handleValidate() {
  validating.value = true;
  validationErrors.value = [];
  pageError.value = null;
  try {
    const res = await api.validateProjectConfig(selectedProjectId.value, config);
    if (res.success && res.data) {
      const result = res.data as { valid: boolean; errors: string[] };
      validationErrors.value = result.valid ? [] : result.errors;
    } else {
      pageError.value = res.error || 'Validation request failed';
    }
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : String(err);
  } finally {
    validating.value = false;
  }
}

async function handleSave() {
  saving.value = true;
  validationErrors.value = [];
  pageError.value = null;
  saveSuccess.value = false;
  try {
    const res = await api.updateProjectConfig(selectedProjectId.value, config);
    if (res.success) {
      saveSuccess.value = true;
      await loadSavedConfigs();
    } else {
      pageError.value = res.error || 'Failed to save config';
    }
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : String(err);
  } finally {
    saving.value = false;
  }
}

async function handleReset() {
  if (!window.confirm('Are you sure you want to reset all config to defaults? This cannot be undone.')) return;
  resetting.value = true;
  pageError.value = null;
  saveSuccess.value = false;
  try {
    const res = await api.resetProjectConfig(selectedProjectId.value);
    if (res.success && res.data) {
      applyConfig(res.data as FullProjectConfig);
      saveSuccess.value = true;
      await loadSavedConfigs();
    } else {
      pageError.value = res.error || 'Failed to reset config';
    }
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : String(err);
  } finally {
    resetting.value = false;
  }
}

function handleExport() {
  const url = api.exportProjectConfigUrl(selectedProjectId.value);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${selectedProjectId.value}-config.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function handleLoadSavedConfig(projectId: string) {
  selectedProjectId.value = projectId;
  projectsStore.setCurrentProjectId(projectId);
  loadConfig();
}

async function handleDeleteSavedConfig(projectId: string) {
  if (!window.confirm(`Are you sure you want to delete configuration for "${projectId}"?`)) return;
  loading.value = true;
  pageError.value = null;
  try {
    const res = await api.deleteProjectConfig(projectId);
    if (res.success) {
      await loadSavedConfigs();
      if (selectedProjectId.value === projectId) {
        selectedProjectId.value = '';
        applyConfig(createDefaultConfig());
      }
    } else {
      pageError.value = res.error || 'Failed to delete config';
    }
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

watch(showEffectiveConfig, async (show) => {
  if (!show || !selectedProjectId.value) return;
  loadingEffective.value = true;
  try {
    const res = await api.getEffectiveProjectConfig(selectedProjectId.value);
    if (res.success && res.data) {
      effectiveConfigJson.value = JSON.stringify(res.data, null, 2);
    }
  } catch { /* non-fatal */ } finally {
    loadingEffective.value = false;
  }
});

onMounted(async () => {
  await projectsStore.loadProjects();
  if (selectedProjectId.value) {
    await loadConfig();
  }
  await loadSavedConfigs();
});
</script>
