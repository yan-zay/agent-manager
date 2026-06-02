<template>
  <div>
    <div class="page-header">
      <h1>Dispatcher Settings</h1>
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
      <n-space>
        <n-button type="info" :loading="validating" @click="handleValidate">Validate</n-button>
        <n-button type="primary" :loading="saving" @click="handleSave">Save</n-button>
        <n-button type="warning" :loading="resetting" @click="handleReset">Reset to Defaults</n-button>
      </n-space>
    </n-spin>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useApi } from '../composables/useApi';
import { useProjectsStore } from '../stores/projects';

interface ProjectConfig {
  dispatcher: {
    interval_seconds: number;
    dry_run: boolean;
    auto_start: boolean;
  };
  workers: {
    b_count: number;
    c_count: number;
    claim_ttl_seconds: number;
    max_attempts: number;
    restart_on_crash: boolean;
    max_restart_attempts: number;
  };
  github: {
    rate_limit_threshold: number;
    retry_max: number;
    retry_backoff_ms: number;
  };
  safety: {
    require_manual_start: boolean;
    allow_real_run: boolean;
  };
}

function createDefaultConfig(): ProjectConfig {
  return {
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
    safety: {
      require_manual_start: true,
      allow_real_run: true,
    },
  };
}

const api = useApi();
const projectsStore = useProjectsStore();
const PROJECT_ID = computed(() => projectsStore.currentProjectId);

const loading = ref(false);
const saving = ref(false);
const validating = ref(false);
const resetting = ref(false);
const pageError = ref<string | null>(null);
const validationErrors = ref<string[]>([]);
const saveSuccess = ref(false);

const config = reactive<ProjectConfig>(createDefaultConfig());

function applyConfig(data: ProjectConfig) {
  config.dispatcher.interval_seconds = data.dispatcher.interval_seconds;
  config.dispatcher.dry_run = data.dispatcher.dry_run;
  config.dispatcher.auto_start = data.dispatcher.auto_start;
  config.workers.b_count = data.workers.b_count;
  config.workers.c_count = data.workers.c_count;
  config.workers.claim_ttl_seconds = data.workers.claim_ttl_seconds;
  config.workers.max_attempts = data.workers.max_attempts;
  config.workers.restart_on_crash = data.workers.restart_on_crash;
  config.workers.max_restart_attempts = data.workers.max_restart_attempts;
  config.github.rate_limit_threshold = data.github.rate_limit_threshold;
  config.github.retry_max = data.github.retry_max;
  config.github.retry_backoff_ms = data.github.retry_backoff_ms;
  config.safety.require_manual_start = data.safety.require_manual_start;
  config.safety.allow_real_run = data.safety.allow_real_run;
}

async function loadConfig() {
  loading.value = true;
  pageError.value = null;
  try {
    const res = await api.getProjectConfig(PROJECT_ID.value);
    if (res.success && res.data) {
      applyConfig(res.data as ProjectConfig);
    } else {
      pageError.value = res.error || 'Failed to load config';
    }
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

async function handleValidate() {
  validating.value = true;
  validationErrors.value = [];
  pageError.value = null;
  try {
    const res = await api.validateProjectConfig(PROJECT_ID.value, config);
    if (res.success && res.data) {
      const result = res.data as { valid: boolean; errors: string[] };
      if (result.valid) {
        validationErrors.value = [];
      } else {
        validationErrors.value = result.errors;
      }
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
    const res = await api.updateProjectConfig(PROJECT_ID.value, config);
    if (res.success) {
      saveSuccess.value = true;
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
    const res = await api.resetProjectConfig(PROJECT_ID.value);
    if (res.success && res.data) {
      applyConfig(res.data as ProjectConfig);
      saveSuccess.value = true;
    } else {
      pageError.value = res.error || 'Failed to reset config';
    }
  } catch (err) {
    pageError.value = err instanceof Error ? err.message : String(err);
  } finally {
    resetting.value = false;
  }
}

onMounted(loadConfig);
</script>
