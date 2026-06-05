<template>
  <div>
    <n-button text @click="$router.push('/issues')" style="margin-bottom: 16px">
      Back to Issues
    </n-button>

    <n-spin :show="store.isLoading">
      <div v-if="store.error">
        <n-alert type="error" title="Error">{{ store.error }}</n-alert>
      </div>

      <template v-else-if="store.currentIssue">
        <!-- Issue Header -->
        <n-card size="small" style="margin-bottom: 16px">
          <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap">
            <span style="font-size: 18px; font-weight: 600">
              #{{ store.currentIssue.id }} - {{ store.currentIssue.github_title || 'Untitled' }}
            </span>
            <n-tag :bordered="false" size="small" :type="stateTagType(store.currentIssue.workflow_state)">
              {{ store.currentIssue.workflow_state }}
            </n-tag>
            <n-tag :bordered="false" size="small" type="info">
              {{ store.currentIssue.project_id }}
            </n-tag>
            <n-button
              text
              tag="a"
              :href="githubIssueUrl"
              target="_blank"
              rel="noopener"
              type="primary"
              size="small"
            >
              GitHub #{{ store.currentIssue.github_issue_number }}
            </n-button>
          </div>
        </n-card>

        <n-grid :cols="2" :x-gap="16" :y-gap="16" responsive="screen" item-responsive>
          <!-- Status Card -->
          <n-gi span="2 m:1">
            <n-card title="Status" size="small">
              <n-descriptions :column="2" size="small" bordered>
                <n-descriptions-item label="Workflow State">
                  <n-tag :bordered="false" size="tiny" :type="stateTagType(store.currentIssue.workflow_state)">
                    {{ store.currentIssue.workflow_state }}
                  </n-tag>
                </n-descriptions-item>
                <n-descriptions-item label="Claimed By">
                  {{ store.currentIssue.claimed_by || '-' }}
                  <template v-if="store.currentIssue.claimed_by_role">
                    ({{ store.currentIssue.claimed_by_role }})
                  </template>
                </n-descriptions-item>
                <n-descriptions-item label="Current PR">
                  <a
                    v-if="store.currentIssue.current_pr_url"
                    :href="store.currentIssue.current_pr_url"
                    target="_blank"
                    rel="noopener"
                    style="color: #18a058"
                  >
                    #{{ store.currentIssue.current_pr_number }}
                  </a>
                  <span v-else>-</span>
                </n-descriptions-item>
                <n-descriptions-item label="Attempts">
                  {{ store.currentIssue.attempt_count }} / {{ store.currentIssue.max_attempts }}
                </n-descriptions-item>
                <n-descriptions-item label="Priority">
                  {{ store.currentIssue.priority }}
                </n-descriptions-item>
                <n-descriptions-item label="Issue Type">
                  {{ store.currentIssue.issue_type }}
                </n-descriptions-item>
                <n-descriptions-item label="Created At">
                  {{ formatTime(store.currentIssue.created_at) }}
                </n-descriptions-item>
                <n-descriptions-item label="Updated At">
                  {{ formatTime(store.currentIssue.updated_at) }}
                </n-descriptions-item>
                <n-descriptions-item v-if="store.currentIssue.last_error" label="Last Error" :span="2">
                  <n-alert type="error" size="small" style="margin: 0">
                    {{ store.currentIssue.last_error }}
                  </n-alert>
                </n-descriptions-item>
                <n-descriptions-item v-if="store.currentIssue.result_summary" label="Result Summary" :span="2">
                  {{ store.currentIssue.result_summary }}
                </n-descriptions-item>
              </n-descriptions>
            </n-card>
          </n-gi>

          <!-- GitHub Info Card -->
          <n-gi span="2 m:1">
            <n-card title="GitHub Info" size="small">
              <n-descriptions :column="2" size="small" bordered>
                <n-descriptions-item label="Issue">
                  <a :href="githubIssueUrl" target="_blank" rel="noopener" style="color: #18a058">
                    #{{ store.currentIssue.github_issue_number }}
                  </a>
                </n-descriptions-item>
                <n-descriptions-item label="Repository">
                  {{ store.currentIssue.github_repo }}
                </n-descriptions-item>
                <n-descriptions-item label="PR">
                  <a
                    v-if="store.currentIssue.current_pr_url"
                    :href="store.currentIssue.current_pr_url"
                    target="_blank"
                    rel="noopener"
                    style="color: #18a058"
                  >
                    #{{ store.currentIssue.current_pr_number }}
                  </a>
                  <span v-else>-</span>
                </n-descriptions-item>
                <n-descriptions-item label="GitHub State">
                  {{ store.currentIssue.github_state || '-' }}
                </n-descriptions-item>
                <n-descriptions-item label="Labels" :span="2">
                  <n-space v-if="githubLabels.length > 0" size="small">
                    <n-tag v-for="label in githubLabels" :key="label" size="tiny" :bordered="false">
                      {{ label }}
                    </n-tag>
                  </n-space>
                  <span v-else>-</span>
                </n-descriptions-item>
                <n-descriptions-item label="Assignees" :span="2">
                  <n-space v-if="githubAssignees.length > 0" size="small">
                    <n-tag v-for="assignee in githubAssignees" :key="assignee" size="tiny" :bordered="false" type="info">
                      {{ assignee }}
                    </n-tag>
                  </n-space>
                  <span v-else>-</span>
                </n-descriptions-item>
              </n-descriptions>
            </n-card>
          </n-gi>
        </n-grid>

        <!-- Timeline -->
        <IssueTimeline :logs="store.issueLogs" style="margin-top: 16px" />

        <!-- Related Events -->
        <n-card title="Related Events" size="small" style="margin-top: 16px">
          <template #header-extra>
            <n-button text size="small" @click="loadRelatedEvents" :loading="eventsLoading">
              Refresh
            </n-button>
          </template>
          <n-spin :show="eventsLoading">
            <n-data-table
              v-if="relatedEvents.length > 0"
              :columns="eventColumns"
              :data="relatedEvents"
              :bordered="false"
              size="small"
              :max-height="300"
            />
            <div v-else style="padding: 20px; text-align: center; color: #999">
              No related events found
            </div>
          </n-spin>
        </n-card>

        <!-- Manual Operations -->
        <n-card title="Manual Operations" size="small" style="margin-top: 16px">
          <n-space vertical :size="12">
            <n-space :size="8" wrap>
              <n-button
                size="small"
                type="warning"
                :disabled="!canRetry"
                @click="showRetryDialog = true"
              >
                Retry
              </n-button>
              <n-button
                size="small"
                type="error"
                :disabled="!canBlock"
                @click="showBlockDialog = true"
              >
                Mark Blocked
              </n-button>
              <n-button
                size="small"
                type="success"
                :disabled="!canUnblock"
                @click="showUnblockDialog = true"
              >
                Unblock to ready_dev
              </n-button>
              <n-button
                size="small"
                type="info"
                :disabled="!canForceReadyReview"
                @click="showForceReadyReviewDialog = true"
              >
                Force ready_review
              </n-button>
              <n-button
                size="small"
                type="info"
                :disabled="!canForceWaitingMerge"
                @click="showForceWaitingMergeDialog = true"
              >
                Force waiting_merge
              </n-button>
              <n-button
                size="small"
                :loading="refreshing"
                @click="doRefreshFromGitHub"
              >
                Refresh from GitHub
              </n-button>
              <n-button
                size="small"
                tag="a"
                :href="githubIssueUrl"
                target="_blank"
                rel="noopener"
              >
                Open GitHub Issue
              </n-button>
              <n-button
                v-if="store.currentIssue.current_pr_url"
                size="small"
                tag="a"
                :href="store.currentIssue.current_pr_url"
                target="_blank"
                rel="noopener"
              >
                Open GitHub PR
              </n-button>
            </n-space>
          </n-space>
        </n-card>

        <!-- Retry Dialog -->
        <n-modal v-model:show="showRetryDialog" preset="dialog" title="Retry Issue" positive-text="Retry" negative-text="Cancel" @positive-click="doRetry" :loading="operationLoading">
          <p>This will transition the issue from <strong>{{ store.currentIssue.workflow_state }}</strong> to <strong>ready_dev</strong> and increment the attempt count.</p>
          <n-input v-model:value="retryReason" type="textarea" placeholder="Reason for retry (required)" :rows="3" />
        </n-modal>

        <!-- Block Dialog -->
        <n-modal v-model:show="showBlockDialog" preset="dialog" title="Mark as Blocked" positive-text="Block" negative-text="Cancel" @positive-click="doBlock" :loading="operationLoading">
          <p>This will mark the issue as <strong>blocked</strong>.</p>
          <n-input v-model:value="blockReason" type="textarea" placeholder="Reason for blocking (required)" :rows="3" />
        </n-modal>

        <!-- Unblock Dialog -->
        <n-modal v-model:show="showUnblockDialog" preset="dialog" title="Unblock Issue" positive-text="Unblock" negative-text="Cancel" @positive-click="doUnblock" :loading="operationLoading">
          <p>This will transition the issue from <strong>blocked</strong> to <strong>ready_dev</strong>.</p>
          <n-input v-model:value="unblockReason" type="textarea" placeholder="Reason for unblocking (required)" :rows="3" />
        </n-modal>

        <!-- Force Ready Review Dialog -->
        <n-modal v-model:show="showForceReadyReviewDialog" preset="dialog" title="Force ready_review" positive-text="Confirm" negative-text="Cancel" @positive-click="doForceReadyReview" :loading="operationLoading">
          <n-alert type="warning" style="margin-bottom: 12px">
            This is a dangerous operation that bypasses the normal workflow.
          </n-alert>
          <p>Force transition to <strong>ready_review</strong> from <strong>{{ store.currentIssue.workflow_state }}</strong>.</p>
          <n-input v-model:value="forceReadyReviewReason" type="textarea" placeholder="Reason (required)" :rows="3" />
        </n-modal>

        <!-- Force Waiting Merge Dialog -->
        <n-modal v-model:show="showForceWaitingMergeDialog" preset="dialog" title="Force waiting_merge" positive-text="Confirm" negative-text="Cancel" @positive-click="doForceWaitingMerge" :loading="operationLoading">
          <n-alert type="warning" style="margin-bottom: 12px">
            This is a dangerous operation that bypasses the normal workflow.
          </n-alert>
          <p>Force transition to <strong>waiting_merge</strong> from <strong>{{ store.currentIssue.workflow_state }}</strong>.</p>
          <n-input v-model:value="forceWaitingMergeReason" type="textarea" placeholder="Reason (required)" :rows="3" />
        </n-modal>
      </template>
    </n-spin>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, h } from 'vue';
import { useRoute } from 'vue-router';
import { useMessage, NTag } from 'naive-ui';
import { useIssuesStore } from '../stores/issues';
import IssueTimeline from '../components/issues/IssueTimeline.vue';
import { useApi } from '../composables/useApi';
import { useSocket } from '../composables/useSocket';

const route = useRoute();
const store = useIssuesStore();
const message = useMessage();
const api = useApi();
const socket = useSocket();

// Operation state
const operationLoading = ref(false);
const refreshing = ref(false);

// Dialog visibility
const showRetryDialog = ref(false);
const showBlockDialog = ref(false);
const showUnblockDialog = ref(false);
const showForceReadyReviewDialog = ref(false);
const showForceWaitingMergeDialog = ref(false);

// Dialog inputs
const retryReason = ref('');
const blockReason = ref('');
const unblockReason = ref('');
const forceReadyReviewReason = ref('');
const forceWaitingMergeReason = ref('');

// Related events
const relatedEvents = ref<Array<{ id: number; level: string; category: string; message: string; createdAt: string }>>([]);
const eventsLoading = ref(false);

const eventColumns = [
  { title: 'Time', key: 'createdAt', width: 140, render: (row: { createdAt: string }) => formatTime(row.createdAt) },
  {
    title: 'Level',
    key: 'level',
    width: 80,
    render: (row: { level: string }) =>
      h(NTag, { size: 'tiny', bordered: false, type: levelTagType(row.level) }, { default: () => row.level }),
  },
  { title: 'Category', key: 'category', width: 130 },
  { title: 'Message', key: 'message', ellipsis: { tooltip: true } },
];

function currentIssueId(): number {
  return parseInt(route.params.id as string);
}

// Computed helpers
const githubIssueUrl = computed(() => {
  const issue = store.currentIssue;
  if (!issue) return '#';
  return `https://github.com/${issue.github_repo}/issues/${issue.github_issue_number}`;
});

const githubLabels = computed((): string[] => {
  const issue = store.currentIssue;
  if (!issue?.github_labels_json) return [];
  try {
    return JSON.parse(issue.github_labels_json);
  } catch {
    return [];
  }
});

const githubAssignees = computed((): string[] => {
  const issue = store.currentIssue;
  if (!issue?.github_assignees_json) return [];
  try {
    return JSON.parse(issue.github_assignees_json);
  } catch {
    return [];
  }
});

const canRetry = computed(() => {
  const state = store.currentIssue?.workflow_state;
  return state === 'blocked' || state === 'cancelled' || state === 'changes_requested';
});

const canBlock = computed(() => {
  const state = store.currentIssue?.workflow_state;
  return state === 'dev_ing' || state === 'review_ing' || state === 'waiting_merge';
});

const canUnblock = computed(() => {
  return store.currentIssue?.workflow_state === 'blocked';
});

const canForceReadyReview = computed(() => {
  const state = store.currentIssue?.workflow_state;
  return state === 'dev_ing' || state === 'blocked';
});

const canForceWaitingMerge = computed(() => {
  const state = store.currentIssue?.workflow_state;
  return state === 'review_ing' || state === 'blocked';
});

// Formatting
function formatTime(t: string | null): string {
  if (!t) return '-';
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function stateTagType(state: string): 'success' | 'warning' | 'error' | 'info' | 'default' {
  if (state === 'completed') return 'success';
  if (state === 'blocked' || state === 'cancelled') return 'error';
  if (state === 'changes_requested') return 'warning';
  if (state === 'dev_ing' || state === 'review_ing') return 'info';
  return 'default';
}

function levelTagType(level: string): 'success' | 'warning' | 'error' | 'info' | 'default' {
  if (level === 'error') return 'error';
  if (level === 'warn') return 'warning';
  if (level === 'event') return 'success';
  if (level === 'info') return 'info';
  return 'default';
}

// Actions
async function doRetry() {
  if (!retryReason.value.trim()) {
    message.warning('Reason is required');
    return false;
  }
  operationLoading.value = true;
  try {
    const res = await api.retryIssue(currentIssueId(), retryReason.value.trim());
    if (res.success) {
      message.success('Issue retried successfully');
      retryReason.value = '';
      await refreshCurrentIssue();
    } else {
      message.error(res.error || 'Retry failed');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Retry failed');
  } finally {
    operationLoading.value = false;
  }
}

async function doBlock() {
  if (!blockReason.value.trim()) {
    message.warning('Reason is required');
    return false;
  }
  operationLoading.value = true;
  try {
    const res = await store.transitionIssue(currentIssueId(), 'blocked');
    if (res.success) {
      message.success('Issue blocked');
      blockReason.value = '';
    } else {
      message.error(res.error || 'Block failed');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Block failed');
  } finally {
    operationLoading.value = false;
  }
}

async function doUnblock() {
  if (!unblockReason.value.trim()) {
    message.warning('Reason is required');
    return false;
  }
  operationLoading.value = true;
  try {
    const res = await store.transitionIssue(currentIssueId(), 'ready_dev');
    if (res.success) {
      message.success('Issue unblocked');
      unblockReason.value = '';
    } else {
      message.error(res.error || 'Unblock failed');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Unblock failed');
  } finally {
    operationLoading.value = false;
  }
}

async function doForceReadyReview() {
  if (!forceReadyReviewReason.value.trim()) {
    message.warning('Reason is required');
    return false;
  }
  operationLoading.value = true;
  try {
    const res = await store.transitionIssue(currentIssueId(), 'ready_review');
    if (res.success) {
      message.success('Forced to ready_review');
      forceReadyReviewReason.value = '';
    } else {
      message.error(res.error || 'Force transition failed');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Force transition failed');
  } finally {
    operationLoading.value = false;
  }
}

async function doForceWaitingMerge() {
  if (!forceWaitingMergeReason.value.trim()) {
    message.warning('Reason is required');
    return false;
  }
  operationLoading.value = true;
  try {
    const res = await store.transitionIssue(currentIssueId(), 'waiting_merge');
    if (res.success) {
      message.success('Forced to waiting_merge');
      forceWaitingMergeReason.value = '';
    } else {
      message.error(res.error || 'Force transition failed');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Force transition failed');
  } finally {
    operationLoading.value = false;
  }
}

async function doRefreshFromGitHub() {
  refreshing.value = true;
  try {
    const res = await api.refreshIssue(currentIssueId());
    if (res.success) {
      message.success('Refreshed from GitHub');
      await refreshCurrentIssue();
    } else {
      message.error(res.error || 'Refresh failed');
    }
  } catch (err) {
    message.error(err instanceof Error ? err.message : 'Refresh failed');
  } finally {
    refreshing.value = false;
  }
}

async function loadRelatedEvents() {
  const issue = store.currentIssue;
  if (!issue) return;

  eventsLoading.value = true;
  try {
    const res = await api.getDispatcherEvents({
      project_id: issue.project_id,
      limit: 50,
    });
    if (res.success) {
      const allEvents = (res.data as Array<{ id?: number; level: string; category: string; message: string; createdAt: string; payload?: { issueId?: number; issue_id?: number } }>) || [];
      const issueId = issue.id;
      relatedEvents.value = allEvents
        .filter(e => {
          const pid = e.payload?.issueId ?? e.payload?.issue_id;
          return pid === issueId || e.message.includes(`#${issueId}`);
        })
        .map(e => ({
          id: e.id ?? 0,
          level: e.level,
          category: e.category,
          message: e.message,
          createdAt: e.createdAt,
        }));
    }
  } catch {
    // silently ignore
  } finally {
    eventsLoading.value = false;
  }
}

// Load and refresh
async function refreshCurrentIssue() {
  const id = currentIssueId();
  if (isNaN(id)) return;
  await store.loadIssue(id);
  await loadRelatedEvents();
}

function handleIssueChanged(...args: unknown[]) {
  const payload = args[0] as { issue?: { id?: number } } | undefined;
  if (payload?.issue?.id === currentIssueId()) refreshCurrentIssue();
}

function handleIssueLogNew(...args: unknown[]) {
  const payload = args[0] as { issueId?: number } | undefined;
  if (payload?.issueId === currentIssueId()) refreshCurrentIssue();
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
