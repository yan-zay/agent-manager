<template>
  <section class="evidence-references" aria-label="可复用证据引用">
    <header class="reference-header">
      <div>
        <h3>可复用证据引用</h3>
        <p>只引用本机已人工验收的上游证据，供当前任务追踪上下文。</p>
      </div>
      <el-button
        circle
        size="small"
        :icon="Refresh"
        :loading="loading"
        title="刷新证据引用"
        aria-label="刷新证据引用"
        @click="refresh"
      />
    </header>

    <el-alert
      class="reference-alert"
      type="warning"
      :closable="false"
      show-icon
      title="上下文引用不继承任何权限"
      description="unsigned_internal / context_only 不继承 execution authorization，不继承 Verification waiver，不继承 reviewer approval，也不继承 human acceptance；同时不替代本任务 required verification、独立 reviewer 与人工验收。"
    />

    <div v-if="capabilities" class="trust-summary">
      <el-tag type="warning" size="small">unsigned_internal</el-tag>
      <el-tag type="info" size="small">context_only</el-tag>
      <el-tag type="danger" size="small">imported_untrusted 禁止</el-tag>
      <el-tag type="danger" size="small">外部 unsigned 禁止</el-tag>
    </div>

    <el-alert
      v-if="loadError"
      class="reference-alert"
      type="error"
      :closable="false"
      show-icon
      title="证据引用校验失败，当前状态按不可用处理"
      :description="loadError"
    />

    <template v-else-if="state && dependencies">
      <el-alert
        v-if="!canEdit"
        class="reference-alert"
        type="info"
        :closable="false"
        show-icon
        title="证据引用已冻结"
        :description="editBlockReason"
      />

      <div class="candidate-heading">
        <strong>已完成的声明依赖</strong>
        <span>{{ completedCandidates.length }} / {{ dependencies.dependencyCount }}</span>
      </div>

      <p v-if="completedCandidates.length === 0" class="empty-copy">
        当前没有同时满足“已声明依赖 + completed”的候选证据。未完成、失败或取消的上游不会出现在选择列表。
      </p>
      <div v-else class="candidate-list">
        <label
          v-for="candidate in completedCandidates"
          :key="candidate.taskId"
          class="candidate-row"
        >
          <input
            type="checkbox"
            :value="candidate.taskId"
            :checked="selectedUpstreamTaskIds.includes(candidate.taskId)"
            :disabled="!canEdit || loading"
            @change="toggleCandidate(candidate.taskId)"
          />
          <span>
            <strong>{{ candidate.name }}</strong>
            <small>#{{ candidate.taskId }} · completed</small>
          </span>
        </label>
      </div>

      <div class="reference-actions">
        <span>已选择 {{ selectedUpstreamTaskIds.length }} 个上下文引用</span>
        <el-button
          type="primary"
          plain
          :loading="loading"
          :disabled="!canEdit || !selectionChanged"
          @click="save"
        >
          保存上下文证据引用
        </el-button>
      </div>

      <el-alert
        v-if="saveError"
        class="reference-alert"
        type="error"
        :closable="false"
        show-icon
        title="保存未获可信确认，未放宽任何门禁"
        :description="saveError"
      />

      <ul v-if="state.references.length" class="bound-list">
        <li v-for="reference in state.references" :key="reference.id">
          <div>
            <strong>上游 #{{ reference.upstreamTaskId }}</strong>
            <span>run #{{ reference.upstreamRunId }} / v{{ reference.upstreamExecutionVersion }}</span>
          </div>
          <dl>
            <div>
              <dt>binding</dt>
              <dd>{{ shortHash(reference.bindingSha256) }}</dd>
            </div>
            <div>
              <dt>snapshot</dt>
              <dd>{{ shortHash(reference.workspaceSnapshotId) }}</dd>
            </div>
          </dl>
        </li>
      </ul>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { useEvidenceReferenceApi } from '../composables/useEvidenceReferenceApi.js'
import { useTaskApi } from '../composables/useTaskApi.js'
import type {
  EvidenceReferenceCapabilities,
  TaskEvidenceReferenceState
} from '../types/evidence-reference.js'
import type { TaskDependencyState, TaskStatus } from '../types/task.js'

const props = defineProps<{
  taskId: string
  taskStatus: TaskStatus
  autoExecute: boolean
  isExecuting: boolean
}>()

const api = useEvidenceReferenceApi()
const { getTaskDependencies } = useTaskApi()
const capabilities = ref<EvidenceReferenceCapabilities | null>(null)
const state = ref<TaskEvidenceReferenceState | null>(null)
const dependencies = ref<TaskDependencyState | null>(null)
const selectedUpstreamTaskIds = ref<string[]>([])
const loadError = ref('')
const saveError = ref('')
let requestSequence = 0

const loading = computed(() => api.loading.value)
const completedCandidates = computed(() =>
  (dependencies.value?.dependencies || []).filter(
    dependency => dependency.status === 'completed'
  )
)
const persistedSelection = computed(() =>
  (state.value?.references || [])
    .map(reference => reference.upstreamTaskId)
    .sort(compareBigIntIds)
)
const selectionChanged = computed(
  () =>
    JSON.stringify([...selectedUpstreamTaskIds.value].sort(compareBigIntIds)) !==
    JSON.stringify(persistedSelection.value)
)
const canEdit = computed(
  () =>
    !props.autoExecute &&
    !props.isExecuting &&
    ['planning', 'plan_ready'].includes(props.taskStatus)
)
const editBlockReason = computed(() => {
  if (props.autoExecute) return '无人值守任务在创建时已有风险授权，不能再添加或替换证据引用。'
  if (props.isExecuting) return '任务存在活跃 run；服务端会冻结全部引用写入。'
  return '引用只能在任何执行授权之前修改；服务端授权记录与活跃 run 锁是最终权威。'
})

function compareBigIntIds(left: string, right: string): number {
  const leftId = BigInt(left)
  const rightId = BigInt(right)
  return leftId < rightId ? -1 : leftId > rightId ? 1 : 0
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function hasNoInheritedAuthority(
  value: EvidenceReferenceCapabilities['inheritedAuthorities']
): boolean {
  return (
    value.executionAuthorization === false &&
    value.verificationWaiver === false &&
    value.reviewerApproval === false &&
    value.humanAcceptance === false
  )
}

function assertContextOnlyCapabilities(
  value: EvidenceReferenceCapabilities
): void {
  const exactTrustSource =
    value.trustSources.length === 1 && value.trustSources[0] === 'local_control'
  const exactAttestation =
    value.acceptedAttestations.length === 1 &&
    value.acceptedAttestations[0] === 'unsigned_internal'
  const requirements = value.requirements
  if (
    value.policyVersion !== 'local-accepted-evidence-v1' ||
    !exactTrustSource ||
    !exactAttestation ||
    value.usageScope !== 'context_only' ||
    !Number.isSafeInteger(value.maxReferencesPerTask) ||
    value.maxReferencesPerTask < 1 ||
    requirements.declaredTaskDependency !== true ||
    requirements.upstreamCompleted !== true ||
    requirements.localHumanAcceptanceAudit !== true ||
    requirements.completedExecuteRun !== true ||
    requirements.localNormalizedExecutionHistory !== true ||
    requirements.verifiedWorkspaceManifestAndCas !== true ||
    !hasNoInheritedAuthority(value.inheritedAuthorities) ||
    value.importedUntrustedAccepted !== false ||
    value.externalUnsignedAccepted !== false
  ) {
    throw new Error('证据能力契约不是严格的本机 context_only 模式')
  }
}

function assertContextOnlyState(
  value: TaskEvidenceReferenceState,
  taskId: string,
  nextDependencies: TaskDependencyState
): void {
  const completedDependencyIds = new Set(
    nextDependencies.dependencies
      .filter(dependency => dependency.status === 'completed')
      .map(dependency => dependency.taskId)
  )
  const referencesAreSafe = value.references.every(
    reference =>
      reference.taskId === taskId &&
      completedDependencyIds.has(reference.upstreamTaskId) &&
      reference.trustSource === 'local_control' &&
      reference.attestation === 'unsigned_internal' &&
      reference.usageScope === 'context_only'
  )
  if (
    value.taskId !== taskId ||
    value.validated !== true ||
    value.validationPolicy !== 'local-accepted-evidence-v1' ||
    value.usageScope !== 'context_only' ||
    value.referenceCount !== value.references.length ||
    !hasNoInheritedAuthority(value.inheritedAuthorities) ||
    !referencesAreSafe
  ) {
    throw new Error('证据引用响应未通过 context_only 完整性校验')
  }
}

function shortHash(value: string): string {
  const normalized = value.startsWith('sha256:') ? value.slice(7) : value
  return normalized.length > 16 ? `${normalized.slice(0, 16)}…` : normalized
}

function toggleCandidate(taskId: string): void {
  if (!canEdit.value) return
  selectedUpstreamTaskIds.value = selectedUpstreamTaskIds.value.includes(taskId)
    ? selectedUpstreamTaskIds.value.filter(value => value !== taskId)
    : [...selectedUpstreamTaskIds.value, taskId].sort(compareBigIntIds)
}

async function refresh(): Promise<void> {
  const sequence = ++requestSequence
  loadError.value = ''
  saveError.value = ''
  try {
    const [nextCapabilities, nextDependencies, nextState] = await Promise.all([
      api.getCapabilities(),
      getTaskDependencies(props.taskId),
      api.getReferences(props.taskId)
    ])
    if (sequence !== requestSequence) return
    assertContextOnlyCapabilities(nextCapabilities)
    assertContextOnlyState(nextState, props.taskId, nextDependencies)
    capabilities.value = nextCapabilities
    dependencies.value = nextDependencies
    state.value = nextState
    selectedUpstreamTaskIds.value = nextState.references
      .map(reference => reference.upstreamTaskId)
      .sort(compareBigIntIds)
  } catch (error: unknown) {
    if (sequence !== requestSequence) return
    capabilities.value = null
    dependencies.value = null
    state.value = null
    selectedUpstreamTaskIds.value = []
    loadError.value = errorMessage(error)
  }
}

async function save(): Promise<void> {
  if (!canEdit.value || !selectionChanged.value || loading.value) return
  const sequence = requestSequence
  const taskId = props.taskId
  saveError.value = ''
  try {
    const nextState = await api.replaceReferences(
      taskId,
      [...selectedUpstreamTaskIds.value].sort(compareBigIntIds)
    )
    if (sequence !== requestSequence || taskId !== props.taskId) return
    if (!capabilities.value || !dependencies.value) {
      throw new Error('证据引用上下文已失效')
    }
    assertContextOnlyCapabilities(capabilities.value)
    assertContextOnlyState(nextState, taskId, dependencies.value)
    state.value = nextState
    selectedUpstreamTaskIds.value = nextState.references
      .map(reference => reference.upstreamTaskId)
      .sort(compareBigIntIds)
    ElMessage.success('上下文证据引用已原子保存；本任务的验证、审查与验收门禁保持不变')
  } catch (error: unknown) {
    if (sequence !== requestSequence || taskId !== props.taskId) return
    selectedUpstreamTaskIds.value = [...persistedSelection.value]
    saveError.value = errorMessage(error)
  }
}

watch(
  () => props.taskId,
  () => {
    capabilities.value = null
    dependencies.value = null
    state.value = null
    selectedUpstreamTaskIds.value = []
    void refresh()
  }
)

onMounted(refresh)

onBeforeUnmount(() => {
  requestSequence++
  capabilities.value = null
  dependencies.value = null
  state.value = null
  selectedUpstreamTaskIds.value = []
})
</script>

<style scoped>
.evidence-references {
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
}

.reference-header,
.candidate-heading,
.reference-actions,
.candidate-row,
.bound-list li > div,
.bound-list dl {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.reference-header {
  align-items: flex-start;
}

.reference-header h3,
.reference-header p {
  margin: 0;
}

.reference-header p,
.empty-copy,
.candidate-heading span,
.candidate-row small,
.bound-list span {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.reference-header p {
  margin-top: 4px;
}

.reference-alert,
.trust-summary,
.candidate-heading,
.candidate-list,
.reference-actions,
.bound-list,
.empty-copy {
  margin-top: 12px;
}

.trust-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.candidate-list {
  display: grid;
  gap: 7px;
}

.candidate-row {
  justify-content: flex-start;
  padding: 9px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  cursor: pointer;
}

.candidate-row span {
  display: grid;
  gap: 2px;
}

.reference-actions {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.bound-list {
  display: grid;
  gap: 8px;
  padding: 0;
  list-style: none;
}

.bound-list li {
  padding: 10px;
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
}

.bound-list dl {
  margin: 8px 0 0;
}

.bound-list dt {
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.bound-list dd {
  margin: 2px 0 0;
  font-family: var(--el-font-family-monospace, monospace);
  font-size: 11px;
}

@media (max-width: 760px) {
  .reference-actions,
  .bound-list dl {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
