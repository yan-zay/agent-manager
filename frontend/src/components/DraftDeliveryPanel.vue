<template>
  <section class="draft-delivery" aria-label="草稿交付准备">
    <header class="delivery-header">
      <div>
        <h3>草稿交付准备</h3>
        <p>
          仅生成证据、准备记录和短期一次性授权；当前不会写入 GitHub 或 GitLab。
        </p>
      </div>
      <el-button
        circle
        size="small"
        :icon="Refresh"
        :loading="loading"
        title="刷新草稿交付状态"
        aria-label="刷新草稿交付状态"
        @click="refresh"
      />
    </header>

    <el-alert
      v-if="loadError"
      class="delivery-alert"
      type="error"
      :closable="false"
      show-icon
      title="草稿交付能力读取失败"
      :description="loadError"
    />

    <template v-if="capabilities">
      <div class="capability-summary">
        <el-tag
          :type="capabilities.operations.preview ? 'success' : 'danger'"
          size="small"
        >
          证据预览
        </el-tag>
        <el-tag
          :type="capabilities.operations.prepare ? 'success' : 'danger'"
          size="small"
        >
          本地准备
        </el-tag>
        <el-tag
          :type="capabilities.operations.authorize ? 'warning' : 'danger'"
          size="small"
        >
          一次性授权
        </el-tag>
        <el-tag type="info" size="small">
          外部 Adapter {{ capabilities.registeredExternalAdapters.length }} 个
        </el-tag>
      </div>

      <el-alert
        v-if="capabilities.registeredExternalAdapters.length === 0"
        class="delivery-alert"
        type="info"
        :closable="false"
        show-icon
        title="外部写入能力未安装"
        description="下列操作只会留下本地证据与授权记录，不会创建远程 PR/MR，也不会改动远程分支。"
      />
    </template>

    <el-alert
      v-if="!eligible"
      class="delivery-alert"
      type="warning"
      :closable="false"
      show-icon
      title="任务尚未进入可准备交付的状态"
      description="只有 awaiting_acceptance 或 completed 任务才能捕获草稿交付证据。"
    />

    <template v-else>
      <ol class="stage-list" aria-label="草稿交付三阶段">
        <li :class="{ active: !previewResult }">
          <b>1</b><span>预览证据</span>
        </li>
        <li :class="{ active: previewResult && !selectedRequest }">
          <b>2</b><span>本地准备</span>
        </li>
        <li :class="{ active: selectedRequest }">
          <b>3</b><span>一次性授权</span>
        </li>
      </ol>

      <div class="delivery-form">
        <el-select v-model="form.provider" aria-label="SCM Provider">
          <el-option label="GitHub" value="github" />
          <el-option label="GitLab" value="gitlab" />
        </el-select>
        <el-input
          v-model="form.repository"
          placeholder="组织/仓库，例如 example/project"
          aria-label="仓库路径"
        />
        <el-input
          v-model="form.baseBranch"
          placeholder="目标基础分支"
          aria-label="目标基础分支"
        />
        <el-input
          v-model="form.title"
          placeholder="标题（留空使用任务名）"
          aria-label="草稿标题"
        />
        <el-input
          v-model="form.body"
          type="textarea"
          :rows="3"
          placeholder="说明（留空生成证据摘要）"
          aria-label="草稿说明"
        />
      </div>

      <div class="delivery-actions">
        <el-button
          type="primary"
          plain
          :loading="loading"
          :disabled="!canPreview"
          @click="previewDelivery"
        >
          预览交付证据
        </el-button>
        <el-button
          type="primary"
          :loading="loading"
          :disabled="!previewResult"
          @click="prepareDelivery"
        >
          持久化准备记录
        </el-button>
      </div>

      <div v-if="previewResult" class="evidence-preview">
        <div class="evidence-heading">
          <strong>预览证据</strong>
          <el-tag
            :type="previewResult.publishability.ready ? 'success' : 'warning'"
            size="small"
          >
            {{ previewResult.publishability.ready ? '证据就绪' : '存在阻断' }}
          </el-tag>
        </div>
        <dl>
          <div>
            <dt>快照</dt>
            <dd>
              {{ shortHash(previewResult.evidence.binding.source.snapshotId) }}
            </dd>
          </div>
          <div>
            <dt>HEAD</dt>
            <dd>
              {{ shortHash(previewResult.evidence.binding.source.headCommit) }}
            </dd>
          </div>
          <div>
            <dt>Profile</dt>
            <dd>
              {{
                shortHash(
                  previewResult.evidence.binding.verification.profileSha256
                )
              }}
            </dd>
          </div>
          <div>
            <dt>证据</dt>
            <dd>{{ shortHash(previewResult.evidenceSha256) }}</dd>
          </div>
        </dl>
        <ul
          v-if="previewResult.publishability.blockers.length"
          class="blocker-list"
        >
          <li
            v-for="blocker in previewResult.publishability.blockers"
            :key="blocker"
          >
            {{ blocker }}
          </li>
        </ul>
        <p class="unsigned-warning">
          {{ previewResult.evidence.attestation.warning }}
        </p>
      </div>

      <div v-if="requests.length" class="prepared-requests">
        <div class="evidence-heading">
          <strong>已准备记录</strong>
          <span>{{ requests.length }} 条</span>
        </div>
        <button
          v-for="request in requests"
          :key="request.id"
          type="button"
          class="request-row"
          :class="{ selected: selectedRequest?.id === request.id }"
          @click="selectedRequestId = request.id"
        >
          <span
            >#{{ request.id }} · {{ request.target.provider }} /
            {{ request.target.repository }}</span
          >
          <el-tag
            :type="request.state === 'authorized' ? 'warning' : 'info'"
            size="small"
          >
            {{ request.state === 'authorized' ? '已有本地授权' : '已准备' }}
          </el-tag>
        </button>
      </div>

      <div v-if="selectedRequest" class="authorization-box">
        <strong>短期一次性授权</strong>
        <p>
          授权仅绑定当前证据、分支、HEAD 与 Verification Profile；当前没有外部
          Adapter 可使用它。
        </p>
        <el-input
          v-model="authorizationReason"
          type="textarea"
          :rows="2"
          placeholder="填写授权原因"
          aria-label="授权原因"
        />
        <el-checkbox v-model="riskAcknowledged">
          我确认这是独立的外部写入风险授权，且不会自动触发任何远程操作
        </el-checkbox>
        <el-button
          type="warning"
          plain
          :loading="loading"
          :disabled="!canAuthorize"
          @click="authorizeDelivery"
        >
          记录 1 小时一次性授权
        </el-button>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { useDeliveryApi } from '../composables/useDeliveryApi.js'
import type {
  DeliveryCapabilities,
  DeliveryProvider,
  DeliveryRequestRecord,
  DraftDeliveryInput,
  DraftDeliveryPreview
} from '../types/delivery.js'
import type { TaskStatus } from '../types/task.js'

const props = defineProps<{
  taskId: string
  taskStatus: TaskStatus
}>()

const api = useDeliveryApi()
const capabilities = ref<DeliveryCapabilities | null>(null)
const previewResult = ref<DraftDeliveryPreview | null>(null)
const requests = ref<DeliveryRequestRecord[]>([])
const selectedRequestId = ref<string | null>(null)
const authorizationReason = ref('供人工检查草稿交付内容')
const riskAcknowledged = ref(false)
const loadError = ref<string | null>(null)
const form = reactive({
  provider: 'github' as DeliveryProvider,
  repository: '',
  baseBranch: 'main',
  title: '',
  body: ''
})
interface TaskRequestScope {
  taskId: string
  epoch: number
  signal: AbortSignal
}

let taskEpoch = 0
let taskAbortController = new AbortController()
let refreshSequence = 0
let capabilitySequence = 0
let requestListSequence = 0
let previewSequence = 0
let prepareSequence = 0
let authorizationSequence = 0

const loading = computed(() => api.loading.value)
const eligible = computed(() =>
  ['awaiting_acceptance', 'completed'].includes(props.taskStatus)
)
const canPreview = computed(
  () =>
    eligible.value &&
    capabilities.value?.operations.preview === true &&
    form.repository.trim().length > 0 &&
    form.baseBranch.trim().length > 0
)
const selectedRequest = computed(
  () =>
    requests.value.find((request) => request.id === selectedRequestId.value) ||
    null
)
const canAuthorize = computed(
  () =>
    capabilities.value?.operations.authorize === true &&
    selectedRequest.value?.taskId === props.taskId &&
    Boolean(selectedRequest.value?.evidence.binding.publishability.ready) &&
    authorizationReason.value.trim().length > 0 &&
    riskAcknowledged.value
)

function deliveryInput(): DraftDeliveryInput {
  return {
    provider: form.provider,
    repository: form.repository.trim(),
    baseBranch: form.baseBranch.trim(),
    ...(form.title.trim() ? { title: form.title.trim() } : {}),
    ...(form.body.trim() ? { body: form.body.trim() } : {})
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function captureTaskScope(): TaskRequestScope {
  return {
    taskId: props.taskId,
    epoch: taskEpoch,
    signal: taskAbortController.signal
  }
}

function isCurrentTaskScope(scope: TaskRequestScope): boolean {
  return (
    !scope.signal.aborted &&
    scope.epoch === taskEpoch &&
    scope.taskId === props.taskId
  )
}

function resetTaskState(): void {
  taskAbortController.abort()
  taskAbortController = new AbortController()
  taskEpoch++
  refreshSequence++
  capabilitySequence++
  requestListSequence++
  previewSequence++
  prepareSequence++
  authorizationSequence++
  previewResult.value = null
  requests.value = []
  selectedRequestId.value = null
  authorizationReason.value = '供人工检查草稿交付内容'
  riskAcknowledged.value = false
  loadError.value = null
  form.provider = 'github'
  form.repository = ''
  form.baseBranch = 'main'
  form.title = ''
  form.body = ''
}

function shortHash(value: string): string {
  const normalized = value.startsWith('sha256:') ? value.slice(7) : value
  return normalized.length > 16 ? `${normalized.slice(0, 16)}…` : normalized
}

async function loadCapabilities(scope: TaskRequestScope): Promise<void> {
  const sequence = ++capabilitySequence
  const result = await api.getCapabilities(scope.signal)
  if (!isCurrentTaskScope(scope) || sequence !== capabilitySequence) return
  capabilities.value = result
}

async function loadRequests(scope: TaskRequestScope): Promise<void> {
  const sequence = ++requestListSequence
  if (!eligible.value) {
    if (isCurrentTaskScope(scope) && sequence === requestListSequence) {
      requests.value = []
      selectedRequestId.value = null
    }
    return
  }
  const result = await api.listRequests(scope.taskId, scope.signal)
  if (!isCurrentTaskScope(scope) || sequence !== requestListSequence) return
  if (result.some((request) => request.taskId !== scope.taskId)) {
    throw new Error('草稿交付请求响应包含其他任务的数据，已拒绝显示')
  }
  requests.value = result
  if (
    !requests.value.some((request) => request.id === selectedRequestId.value)
  ) {
    selectedRequestId.value = requests.value[0]?.id || null
  }
}

async function refresh(): Promise<void> {
  const scope = captureTaskScope()
  const sequence = ++refreshSequence
  loadError.value = null
  try {
    await Promise.all([loadCapabilities(scope), loadRequests(scope)])
  } catch (error: unknown) {
    if (
      !isCurrentTaskScope(scope) ||
      sequence !== refreshSequence ||
      isAbortError(error)
    ) {
      return
    }
    loadError.value = errorMessage(error)
  }
}

async function previewDelivery(): Promise<void> {
  const scope = captureTaskScope()
  const sequence = ++previewSequence
  try {
    const result = await api.preview(
      scope.taskId,
      deliveryInput(),
      scope.signal
    )
    if (!isCurrentTaskScope(scope) || sequence !== previewSequence) return
    if (result.evidence.binding.task.id !== scope.taskId) {
      throw new Error('草稿交付预览响应不属于当前任务，已拒绝显示')
    }
    previewResult.value = result
  } catch (error: unknown) {
    if (
      !isCurrentTaskScope(scope) ||
      sequence !== previewSequence ||
      isAbortError(error)
    ) {
      return
    }
    previewResult.value = null
    ElMessage.error(errorMessage(error))
  }
}

async function prepareDelivery(): Promise<void> {
  const preview = previewResult.value
  const scope = captureTaskScope()
  if (!preview || preview.evidence.binding.task.id !== scope.taskId) return
  const sequence = ++prepareSequence
  try {
    const result = await api.prepare(
      scope.taskId,
      deliveryInput(),
      preview.evidenceSha256,
      scope.signal
    )
    if (!isCurrentTaskScope(scope) || sequence !== prepareSequence) return
    if (result.request.taskId !== scope.taskId) {
      throw new Error('草稿交付准备响应不属于当前任务，已拒绝显示')
    }
    await loadRequests(scope)
    if (!isCurrentTaskScope(scope) || sequence !== prepareSequence) return
    if (requests.value.some((request) => request.id === result.request.id)) {
      selectedRequestId.value = result.request.id
    }
    ElMessage.success('草稿交付准备记录已本地持久化，未执行外部写入')
  } catch (error: unknown) {
    if (
      !isCurrentTaskScope(scope) ||
      sequence !== prepareSequence ||
      isAbortError(error)
    ) {
      return
    }
    previewResult.value = null
    ElMessage.error(errorMessage(error))
  }
}

async function authorizeDelivery(): Promise<void> {
  const request = selectedRequest.value
  const scope = captureTaskScope()
  if (!request || request.taskId !== scope.taskId || !canAuthorize.value) return
  const sequence = ++authorizationSequence
  try {
    const result = await api.authorize(
      request.id,
      {
        reason: authorizationReason.value.trim(),
        riskAcknowledged: true,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
      },
      scope.signal
    )
    if (!isCurrentTaskScope(scope) || sequence !== authorizationSequence) return
    if (
      result.authorization.taskId !== scope.taskId ||
      result.authorization.deliveryRequestId !== request.id
    ) {
      throw new Error('草稿交付授权响应不属于当前任务或请求，已拒绝显示')
    }
    riskAcknowledged.value = false
    await loadRequests(scope)
    if (!isCurrentTaskScope(scope) || sequence !== authorizationSequence) return
    ElMessage.success('一次性授权已本地记录；当前不会触发远程操作')
  } catch (error: unknown) {
    if (
      !isCurrentTaskScope(scope) ||
      sequence !== authorizationSequence ||
      isAbortError(error)
    ) {
      return
    }
    ElMessage.error(errorMessage(error))
  }
}

watch(
  () => [
    form.provider,
    form.repository,
    form.baseBranch,
    form.title,
    form.body
  ],
  () => {
    previewSequence++
    prepareSequence++
    previewResult.value = null
  }
)

watch(
  () => [props.taskId, props.taskStatus],
  () => {
    resetTaskState()
    void refresh()
  },
  { flush: 'sync' }
)

onMounted(refresh)
onBeforeUnmount(() => {
  taskAbortController.abort()
  taskEpoch++
})
</script>

<style scoped>
.draft-delivery {
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
}

.delivery-header,
.capability-summary,
.delivery-actions,
.evidence-heading,
.request-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.delivery-header,
.evidence-heading,
.request-row {
  justify-content: space-between;
}

.delivery-header h3,
.delivery-header p,
.authorization-box p,
.unsigned-warning {
  margin: 0;
}

.delivery-header p,
.authorization-box p,
.unsigned-warning {
  margin-top: 4px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.55;
}

.delivery-alert,
.capability-summary,
.stage-list,
.delivery-form,
.delivery-actions,
.evidence-preview,
.prepared-requests,
.authorization-box {
  margin-top: 12px;
}

.capability-summary {
  flex-wrap: wrap;
}

.stage-list {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  padding: 0;
  list-style: none;
}

.stage-list li {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px;
  border-radius: 6px;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color-light);
  font-size: 12px;
}

.stage-list li.active {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}

.stage-list b {
  display: inline-grid;
  width: 20px;
  height: 20px;
  place-items: center;
  border-radius: 50%;
  background: var(--el-bg-color);
}

.delivery-form {
  display: grid;
  grid-template-columns: 120px 1fr 150px;
  gap: 8px;
}

.delivery-form > :nth-child(4),
.delivery-form > :nth-child(5) {
  grid-column: 1 / -1;
}

.evidence-preview,
.prepared-requests,
.authorization-box {
  padding: 12px;
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
}

.evidence-preview dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin: 10px 0 0;
}

.evidence-preview dt {
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.evidence-preview dd {
  margin: 2px 0 0;
  font-family: var(--el-font-family-monospace, monospace);
  font-size: 11px;
}

.blocker-list {
  margin: 10px 0 0;
  padding-left: 20px;
  color: var(--el-color-warning-dark-2);
  font-size: 12px;
}

.request-row {
  width: 100%;
  margin-top: 8px;
  padding: 9px;
  border: 1px solid transparent;
  border-radius: 5px;
  color: inherit;
  background: var(--el-bg-color);
  text-align: left;
  cursor: pointer;
}

.request-row.selected {
  border-color: var(--el-color-primary-light-5);
}

.authorization-box {
  display: grid;
  gap: 9px;
}

@media (max-width: 760px) {
  .delivery-form,
  .evidence-preview dl {
    grid-template-columns: 1fr;
  }

  .delivery-form > :nth-child(4),
  .delivery-form > :nth-child(5) {
    grid-column: auto;
  }

  .delivery-actions {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
