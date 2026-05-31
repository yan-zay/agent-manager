<template>
  <div>
    <n-button text @click="$router.push('/issues')" style="margin-bottom:16px">
      ← Back to Issues
    </n-button>

    <n-spin :show="store.isLoading">
      <div v-if="store.error">
        <n-alert type="error" :title="store.error" />
      </div>

      <template v-else-if="store.currentIssue">
        <n-card :title="`#${store.currentIssue.id} - ${store.currentIssue.github_title || ''}`" size="small">
          <n-descriptions :column="2" size="small" bordered>
            <n-descriptions-item label="State">
              <n-tag :bordered="false" size="tiny">{{ store.currentIssue.workflow_state }}</n-tag>
            </n-descriptions-item>
            <n-descriptions-item label="Priority">{{ store.currentIssue.priority }}</n-descriptions-item>
            <n-descriptions-item label="Type">{{ store.currentIssue.issue_type }}</n-descriptions-item>
            <n-descriptions-item label="Claimed By">{{ store.currentIssue.claimed_by || '-' }}</n-descriptions-item>
            <n-descriptions-item label="PR">#{{ store.currentIssue.current_pr_number || '-' }}</n-descriptions-item>
            <n-descriptions-item label="Attempt">{{ store.currentIssue.attempt_count }}/{{ store.currentIssue.max_attempts }}</n-descriptions-item>
          </n-descriptions>
        </n-card>

        <n-card title="Manual Transition" size="small" style="margin-top:16px">
          <n-space>
            <n-select v-model:value="targetState" :options="transitionOptions" placeholder="Select target state..." style="width:200px" size="small" />
            <n-button type="primary" size="small" @click="doTransition" :disabled="!targetState" :loading="transitioning">
              Execute Transition
            </n-button>
          </n-space>
        </n-card>

        <IssueTimeline :logs="store.issueLogs" style="margin-top:16px" />
      </template>
    </n-spin>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { useRoute } from 'vue-router';
import { useMessage } from 'naive-ui';
import { useIssuesStore } from '../stores/issues';
import IssueTimeline from '../components/issues/IssueTimeline.vue';
import { useApi } from '../composables/useApi';
import { useSocket } from '../composables/useSocket';

const route = useRoute();
const store = useIssuesStore();
const message = useMessage();
const api = useApi();
const socket = useSocket();
const targetState = ref<string | null>(null);
const transitioning = ref(false);
const transitionOptions = ref<Array<{ label: string; value: string }>>([]);

async function loadTransitionOptions() {
  const id = currentIssueId();
  if (isNaN(id)) return;

  const res = await api.getIssueTransitions(id);
  if (!res.success) {
    transitionOptions.value = [];
    return;
  }

  const data = res.data as { transitions?: string[] };
  transitionOptions.value = (data.transitions || []).map(state => ({ label: state, value: state }));
}

async function doTransition() {
  if (!targetState.value) return;
  transitioning.value = true;
  try {
    const id = parseInt(route.params.id as string);
    const res = await store.transitionIssue(id, targetState.value);
    if (res.success) {
      message.success(`Transition successful -> ${targetState.value}`);
      targetState.value = null;
      await loadTransitionOptions();
    } else {
      message.error(res.error || 'Transition failed');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Transition failed');
  } finally {
    transitioning.value = false;
  }
}

function currentIssueId() {
  return parseInt(route.params.id as string);
}

function refreshCurrentIssue() {
  const id = currentIssueId();
  if (!isNaN(id)) {
    store.loadIssue(id);
    void loadTransitionOptions();
  }
}

function handleIssueChanged(...args: unknown[]) {
  const payload = args[0] as { issue?: { id?: number } };
  if (payload.issue?.id === currentIssueId()) refreshCurrentIssue();
}

function handleIssueLogNew(...args: unknown[]) {
  const payload = args[0] as { issueId?: number };
  if (payload.issueId === currentIssueId()) refreshCurrentIssue();
}

onMounted(() => {
  refreshCurrentIssue();
  socket.connect();
  socket.onEvent('issue:changed', handleIssueChanged);
  socket.onEvent('issue-log:new', handleIssueLogNew);
});

onUnmounted(() => {
  socket.offEvent('issue:changed', handleIssueChanged);
  socket.offEvent('issue-log:new', handleIssueLogNew);
  socket.disconnect();
});
</script>
