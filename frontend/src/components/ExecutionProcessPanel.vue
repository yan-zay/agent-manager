<template>
  <section class="execution-process" aria-label="执行过程">
    <header class="process-header">
      <div>
        <div class="process-title-row">
          <h3>执行过程</h3>
          <span v-if="activeInvocation" class="live-indicator">
            <span class="live-dot" />实时
          </span>
        </div>
        <p>运行、Agent 调用、控制面验证与审查证据</p>
      </div>
      <el-button
        circle
        size="small"
        :icon="Refresh"
        :loading="loading"
        title="刷新执行过程"
        aria-label="刷新执行过程"
        @click="loadData()"
      />
    </header>

    <div class="task-state-row">
      <el-tag :type="getStatusType(taskStatus)" size="small">
        {{ getStatusLabel(taskStatus) }}
      </el-tag>
      <span>执行产物 {{ executionVersions.length }} 轮</span>
      <span>代码审查 {{ codeReviews.length }} 次</span>
      <span v-if="currentIteration">当前轮次 {{ currentIteration }}</span>
    </div>

    <div v-if="pathPolicy.allow.length || pathPolicy.deny.length" class="task-state-row policy-row">
      <span>路径门禁</span>
      <el-tag v-if="pathPolicy.allow.length" type="success" size="small">
        allow {{ pathPolicy.allow.length }}
      </el-tag>
      <el-tag v-if="pathPolicy.deny.length" type="danger" size="small">
        deny {{ pathPolicy.deny.length }}
      </el-tag>
    </div>
    <el-alert
      v-if="verificationWaiver"
      class="monitor-warning"
      :type="waiverExpired ? 'error' : 'warning'"
      :closable="false"
      show-icon
      :title="waiverExpired ? '验证豁免已过期，门禁将自动阻断' : '本任务存在限时验证豁免'"
      :description="waiverDescription"
    />

    <div class="stage-strip" aria-label="执行阶段概览">
      <div
        v-for="stage in progressStages"
        :key="stage.label"
        class="stage-item"
        :class="'stage-' + stage.state"
      >
        <span class="stage-marker">{{ stageMarker(stage.state) }}</span>
        <span class="stage-label">{{ stage.label }}</span>
      </div>
    </div>

    <div v-if="activeInvocation || activeRun || currentAgent" class="current-activity">
      <span class="activity-pulse" />
      <div>
        <strong>
          {{
            activeInvocation
              ? getPhaseLabel(activeInvocation.phase)
              : activeRun
                ? getRunTypeLabel(activeRun.runType) + '运行中'
                : getAgentLabel(currentAgent!) + ' 正在处理'
          }}
        </strong>
        <div class="activity-meta">
          <template v-if="activeInvocation">
            Agent {{ activeInvocation.agentRole }}
            <span v-if="activeInvocation.iteration">· 第 {{ activeInvocation.iteration }} 轮</span>
            · {{ formatTime(activeInvocation.startedAt, 'time') }} 开始
          </template>
          <template v-else-if="activeRun">
            Run #{{ activeRun.id }} · {{ formatTime(activeRun.startedAt, 'time') }} 开始
          </template>
          <template v-else>来自任务快照；精确状态以 Agent 调用记录为准</template>
        </div>
      </div>
    </div>

    <el-alert
      v-if="loadError"
      class="monitor-warning"
      type="warning"
      :closable="false"
      show-icon
      :title="loadError"
    />

    <section v-if="runs.length" class="process-section">
      <div class="section-heading">
        <h4>运行记录</h4>
        <span>最近 {{ recentRuns.length }} / {{ runs.length }}</span>
      </div>
      <div class="run-list">
        <div v-for="run in recentRuns" :key="run.id" class="run-row">
          <span class="run-status-dot" :class="'run-' + run.status" />
          <div class="run-main">
            <div class="run-title">
              Run #{{ run.id }} · {{ getRunTypeLabel(run.runType) }}
              <span v-if="run.result?.iterations">· {{ run.result.iterations }} 轮</span>
            </div>
            <div class="run-time">
              {{ formatTime(run.startedAt) }}
              <template v-if="run.completedAt"> → {{ formatTime(run.completedAt) }}</template>
            </div>
            <div v-if="run.errorMessage" class="run-error">
              {{ run.errorMessage }}
            </div>
          </div>
          <el-tag :type="getRunStatusType(run.status)" size="small">
            {{ getRunStatusLabel(run.status) }}
          </el-tag>
        </div>
      </div>
    </section>

    <section class="process-section">
      <div class="section-heading">
        <h4>Agent 调用</h4>
        <span v-if="monitoring">{{ monitoring.summary.totalInvocations }} 次</span>
      </div>
      <div v-if="recentInvocations.length" class="invocation-list">
        <div
          v-for="invocation in recentInvocations"
          :key="invocation.id"
          class="invocation-row"
          :class="{ 'invocation-running': invocation.status === 'running' }"
        >
          <span class="agent-chip" :class="'agent-' + invocation.agentRole">
            {{ invocation.agentRole }}
          </span>
          <div class="invocation-main">
            <strong>{{ getPhaseLabel(invocation.phase) }}</strong>
            <span>
              {{ invocation.iteration ? '第 ' + invocation.iteration + ' 轮 · ' : '' }}
              {{ invocation.readOnly ? '只读' : '可写' }} ·
              {{ formatTime(invocation.startedAt, 'time') }}
            </span>
            <span v-if="invocation.errorMessage" class="invocation-error">
              {{ invocation.errorMessage }}
            </span>
          </div>
          <div class="invocation-side">
            <el-tag :type="getInvocationStatusType(invocation.status)" size="small">
              {{ getInvocationStatusLabel(invocation.status) }}
            </el-tag>
            <span v-if="invocation.status !== 'running'">
              {{ formatDuration(invocation.duration) }}
            </span>
          </div>
        </div>
      </div>
      <div v-else-if="!loading" class="legacy-note">
        此任务没有逐调用监控记录。历史任务仍可从下方执行产物、控制面验证、代码审查和关键消息查看完整过程。
      </div>
    </section>

    <section v-if="monitoring?.reviewEfficiency" class="process-section efficiency-section">
      <div class="section-heading">
        <h4>审查效率证据</h4>
        <span>基于持久化 run / invocation / snapshot 计算</span>
      </div>
      <div class="efficiency-grid">
        <div class="efficiency-card">
          <strong>Reviewer-only retry</strong>
          <b>{{ monitoring.reviewEfficiency.reviewerOnlyRetry.attempts }} 次</b>
          <span>
            避免 A 调用 {{ monitoring.reviewEfficiency.reviewerOnlyRetry.avoidedAInvocations }} 次
          </span>
          <el-tag
            :type="monitoring.reviewEfficiency.reviewerOnlyRetry.invariantSatisfied ? 'success' : 'danger'"
            size="small"
          >
            A 空跑 {{ monitoring.reviewEfficiency.reviewerOnlyRetry.aInvocationsDuringRetry }} 次
          </el-tag>
        </div>
        <div class="efficiency-card">
          <strong>验证复用</strong>
          <b>{{ monitoring.reviewEfficiency.verificationReuse.observations }} 条证据</b>
          <span>相同快照不得重复运行同一 Verification Profile 命令</span>
          <el-tag
            :type="monitoring.reviewEfficiency.verificationReuse.invariantSatisfied ? 'success' : 'danger'"
            size="small"
          >
            重复 {{ monitoring.reviewEfficiency.verificationReuse.duplicateExecutionsOnSameSnapshot }} 次
          </el-tag>
        </div>
        <div class="efficiency-card">
          <strong>问题合并</strong>
          <b>{{ formatPercent(monitoring.reviewEfficiency.issueDecisions.avoidanceRate) }}</b>
          <span>
            {{ monitoring.reviewEfficiency.issueDecisions.duplicateDecisionsAvoided }} 次重复人工决策已避免
          </span>
        </div>
        <div class="efficiency-card">
          <strong>采纳项证据覆盖</strong>
          <b>{{ formatPercent(monitoring.reviewEfficiency.adoptedIssueEvidence.coverageRate) }}</b>
          <span>
            {{ monitoring.reviewEfficiency.adoptedIssueEvidence.withResolutionEvidence }} /
            {{ monitoring.reviewEfficiency.adoptedIssueEvidence.adopted }} 已有后续快照验证或审查证据
          </span>
        </div>
      </div>
    </section>

    <section v-if="executionVersions.length" class="process-section evidence-section">
      <div class="section-heading">
        <h4>执行产物与验证</h4>
        <span>{{ executionVersions.length }} 个版本</span>
      </div>

      <details
        v-for="(version, index) in reversedExecutionVersions"
        :key="[version.runId || 'version', version.version, index].join('-')"
        class="execution-version"
        :open="index === 0"
      >
        <summary>
          <span class="version-badge">v{{ version.version }}</span>
          <span class="version-summary">
            <strong>第 {{ version.version }} 轮执行</strong>
            <small>
              <span v-if="version.runId">Run #{{ version.runId }} · </span>
              {{ formatTime(version.timestamp) }}
            </small>
          </span>
          <span class="version-evidence">
            <el-tag
              v-if="getVerificationSummary(version).total"
              :type="getVerificationSummary(version).failed ? 'danger' : 'success'"
              size="small"
            >
              验证 {{ getVerificationSummary(version).passed }}/{{
                getVerificationSummary(version).total
              }}
            </el-tag>
            <el-tag v-else type="info" size="small">无验证记录</el-tag>
            <el-tag
              v-if="getReviewsForVersion(version).length"
              :type="getReviewIssueCount(version) ? 'warning' : 'success'"
              size="small"
            >
              审查 {{ getReviewsForVersion(version).length }} 次
            </el-tag>
          </span>
        </summary>

        <div class="version-body">
          <div v-if="version.baseCommit || version.headCommit" class="commit-row">
            <span v-if="version.baseCommit"
              >基线 <code>{{ shortCommit(version.baseCommit) }}</code></span
            >
            <span v-if="version.headCommit"
              >结果 <code>{{ shortCommit(version.headCommit) }}</code></span
            >
            <span v-if="version.workspaceSnapshotId" :title="version.workspaceSnapshotId">
              快照 <code>{{ shortSnapshot(version.workspaceSnapshotId) }}</code>
            </span>
          </div>

          <div v-if="version.report" class="evidence-block">
            <h5>A 执行报告</h5>
            <div class="pre-wrap report-text">{{ version.report }}</div>
          </div>

          <div v-if="version.changedFiles || version.untrackedFiles?.length" class="evidence-block">
            <h5>变更文件</h5>
            <pre v-if="version.changedFiles">{{ version.changedFiles }}</pre>
            <ul v-if="version.untrackedFiles?.length" class="untracked-list">
              <li v-for="file in version.untrackedFiles" :key="file">未跟踪：{{ file }}</li>
            </ul>
          </div>

          <div class="evidence-block">
            <h5>控制面独立验证</h5>
            <div v-if="version.verificationResults?.length" class="verification-list">
              <div
                v-for="(result, resultIndex) in version.verificationResults"
                :key="result.name + '-' + resultIndex"
                class="verification-item"
                :class="result.passed ? 'verification-passed' : 'verification-failed'"
              >
                <div class="verification-header">
                  <span>{{ result.passed ? '✓' : '×' }}</span>
                  <strong>{{ result.name }}</strong>
                  <el-tag v-if="result.waived" type="warning" size="small">waived</el-tag>
                  <el-tag
                    v-if="result.classification"
                    :type="getVerificationClassificationType(result.classification)"
                    size="small"
                  >
                    {{ getVerificationClassificationLabel(result.classification) }}
                  </el-tag>
                  <el-tag v-if="result.required" type="warning" size="small">required</el-tag>
                  <span class="verification-duration">{{ formatDuration(result.duration) }}</span>
                </div>
                <code v-if="result.command" class="verification-command">{{ result.command }}</code>
                <div v-if="result.profileSha256" class="verification-binding">
                  profile {{ result.profileSha256.slice(0, 12) }}… · {{ result.profileVersion }} ·
                  base {{ result.baseCommit?.slice(0, 12) || 'missing' }} · snapshot
                  {{ result.workspaceSnapshotId?.slice(0, 19) || 'missing' }}…
                  <template v-if="result.baseline">
                    · baseline {{ result.baseline.workspaceSnapshotId.slice(0, 19) }}…
                  </template>
                </div>
                <details v-if="result.output" class="raw-evidence">
                  <summary>查看验证输出</summary>
                  <pre>{{ result.output }}</pre>
                </details>
              </div>
            </div>
            <div v-else class="empty-evidence">
              该执行版本没有结构化 Verification Profile 结果。
            </div>
          </div>

          <div v-if="getReviewsForVersion(version).length" class="evidence-block">
            <h5>B / C 代码审查</h5>
            <div class="review-summary-list">
              <div
                v-for="review in getReviewsForVersion(version)"
                :key="review.id"
                class="review-summary-row"
              >
                <span class="agent-chip" :class="'agent-' + review.agent">{{ review.agent }}</span>
                <div>
                  <strong>{{ review.overallAssessment || '审查完成' }}</strong>
                  <span>
                    {{ review.issues.length }} 个问题
                    <template v-if="review.suggestions.length">
                      · {{ review.suggestions.length }} 条建议
                    </template>
                    <template v-if="review.workspaceSnapshotId">
                      · snapshot {{ shortSnapshot(review.workspaceSnapshotId) }}
                    </template>
                  </span>
                </div>
              </div>
            </div>
          </div>

          <details v-if="version.tests || version.testCommand" class="raw-evidence">
            <summary>测试摘要与命令</summary>
            <code v-if="version.testCommand" class="verification-command">
              {{ version.testCommand }}
            </code>
            <pre v-if="version.tests">{{ version.tests }}</pre>
          </details>
          <details v-if="version.diff" class="raw-evidence">
            <summary>查看代码 Diff</summary>
            <pre>{{ version.diff }}</pre>
          </details>
          <details v-if="version.failureLog" class="raw-evidence failure-evidence">
            <summary>查看失败日志</summary>
            <pre>{{ version.failureLog }}</pre>
          </details>
        </div>
      </details>
    </section>

    <section v-if="processMessages.length" class="process-section">
      <div class="section-heading">
        <h4>关键过程消息</h4>
        <span>最近 {{ processMessages.length }} 条</span>
      </div>
      <div class="process-message-list">
        <details v-for="message in processMessages" :key="message.id" class="process-message">
          <summary>
            <span class="message-kind">{{ getMessageTypeLabel(message.type) }}</span>
            <strong>{{ getAgentLabel(message.role) }}</strong>
            <time>{{ formatTime(message.timestamp) }}</time>
            <span class="message-preview">{{ getMessagePreview(message.content) }}</span>
          </summary>
          <div class="pre-wrap process-message-content">
            {{ message.content }}
          </div>
        </details>
      </div>
    </section>

    <el-empty
      v-if="!hasProcessEvidence && !loading"
      :image-size="54"
      description="尚无执行过程；批准方案并开始执行后会在这里实时显示"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { Refresh } from '@element-plus/icons-vue'
import { useTaskApi } from '../composables/useTaskApi.js'
import { formatTime } from '../utils/format.js'
import { getAgentLabel, getStatusLabel, getStatusType } from '../utils/status.js'
import type {
  ChatMessage,
  CodeReview,
  ExecutionVersion,
  TaskMonitoring,
  TaskPathPolicy,
  TaskRunRecord,
  TaskStatus,
  VerificationWaiver
} from '../types/task.js'
import type { VerificationClassification } from '../types/task.js'

const props = defineProps<{
  taskId: string
  taskStatus: TaskStatus
  currentIteration: number
  currentAgent: string | null
  executionVersions: ExecutionVersion[]
  codeReviews: CodeReview[]
  messages: ChatMessage[]
  pathPolicy: TaskPathPolicy
  verificationWaiver: VerificationWaiver | null
}>()

const waiverExpired = computed(
  () => Boolean(props.verificationWaiver) && new Date(props.verificationWaiver!.expiresAt).getTime() <= Date.now()
)
const waiverDescription = computed(() => {
  const waiver = props.verificationWaiver
  if (!waiver) return ''
  return `${waiver.reason}；批准人：${waiver.actor.label}；到期：${formatTime(waiver.expiresAt)}；作用域：仅 profile ${waiver.scope.profileSha256.slice(0, 12)}… 无命令覆盖。`
})

const { getTaskMonitoring, getTaskRuns } = useTaskApi()
const runs = ref<TaskRunRecord[]>([])
const monitoring = ref<TaskMonitoring | null>(null)
const loading = ref(false)
const loadError = ref('')
let refreshTimer: ReturnType<typeof setInterval> | undefined

const recentRuns = computed(() => runs.value.slice(0, 6))
const recentInvocations = computed(() =>
  [...(monitoring.value?.invocations || [])].reverse().slice(0, 16)
)
const activeInvocation = computed(() =>
  recentInvocations.value.find(invocation => invocation.status === 'running')
)
const activeRun = computed(() => runs.value.find(run => run.status === 'running'))
const reversedExecutionVersions = computed(() => [...props.executionVersions].reverse())
const latestExecutionVersion = computed(() => props.executionVersions.at(-1))

const reviewsByExecutionVersion = computed(() => {
  const assignments = new Map<ExecutionVersion, CodeReview[]>()
  const versionsByRun = new Map<string, ExecutionVersion[]>()

  for (const version of props.executionVersions) {
    assignments.set(version, [])
    if (!version.runId) continue
    const runId = String(version.runId)
    const runVersions = versionsByRun.get(runId) || []
    runVersions.push(version)
    versionsByRun.set(runId, runVersions)
  }

  for (const runVersions of versionsByRun.values()) {
    runVersions.sort(compareEvidenceTime)
  }

  for (const review of props.codeReviews) {
    let target: ExecutionVersion | undefined

    if (review.runId) {
      const runVersions = versionsByRun.get(String(review.runId)) || []
      target = findVersionBeforeReview(runVersions, review)

      // Older imported records may not have usable timestamps. Within one run,
      // review.version is the execution-loop iteration, so use its ordinal as a
      // fallback before considering a task-global version number.
      if (!target && review.version > 0) target = runVersions[review.version - 1]
      if (!target) target = runVersions.find(version => version.version === review.version)
      if (!target && runVersions.length === 1) target = runVersions[0]
    }

    // Legacy records predate runId. Their review.version refers to the persisted
    // task-global execution version.
    if (!target) {
      target = props.executionVersions.find(
        version => version.version === review.version && (!review.runId || !version.runId)
      )
    }

    if (!target) continue
    assignments.get(target)?.push(review)
  }

  return assignments
})

const processMessages = computed(() =>
  props.messages
    .filter(
      message =>
        message.type === 'action' || message.type === 'review' || message.type === 'decision'
    )
    .slice(-30)
    .reverse()
)

const hasProcessEvidence = computed(
  () =>
    runs.value.length > 0 ||
    recentInvocations.value.length > 0 ||
    props.executionVersions.length > 0 ||
    props.codeReviews.length > 0 ||
    processMessages.value.length > 0
)

type StageState = 'pending' | 'active' | 'completed' | 'attention'

const progressStages = computed<Array<{ label: string; state: StageState }>>(() => {
  const latest = latestExecutionVersion.value
  const verification = latest?.verificationResults || []
  const latestReviews = latest ? getReviewsForVersion(latest) : []
  const hasUnresolvedReviewIssues = latestReviews.some(review =>
    review.issues.some(issue => issue.decision !== 'adopted' && issue.decision !== 'rejected')
  )
  const activePhase = activeInvocation.value?.phase
  const reviewInvocationActive =
    activePhase === 'code_review' || activePhase === 'code_review_format_repair'
  const reviewSnapshotActive =
    !activeInvocation.value &&
    props.taskStatus === 'executing' &&
    (props.currentAgent === 'B' || props.currentAgent === 'C')
  const reviewActive = reviewInvocationActive || reviewSnapshotActive
  const executionActive = activeInvocation.value
    ? activePhase === 'execution'
    : props.taskStatus === 'executing' && !reviewActive

  return [
    {
      label: 'A 实现',
      state: executionActive ? 'active' : latest ? 'completed' : 'pending'
    },
    {
      label: '控制面验证',
      state: verification.some(result => result.required && !result.passed)
        ? 'attention'
        : verification.length
          ? 'completed'
          : 'pending'
    },
    {
      label: 'B / C 审查',
      state: reviewActive
        ? 'active'
        : hasUnresolvedReviewIssues
          ? 'attention'
          : latestReviews.length
            ? 'completed'
            : 'pending'
    },
    {
      label: '人工验收',
      state:
        props.taskStatus === 'completed'
          ? 'completed'
          : props.taskStatus === 'awaiting_acceptance'
            ? 'active'
            : 'pending'
    }
  ]
})

watch(
  () => props.taskId,
  taskId => {
    runs.value = []
    monitoring.value = null
    loadError.value = ''
    void loadData()
    configurePolling(taskId)
  },
  { immediate: true }
)

watch(
  () => props.taskStatus,
  () => configurePolling(props.taskId)
)

async function loadData(silent = false) {
  const requestedTaskId = props.taskId
  if (!silent) loading.value = true
  try {
    const [runData, monitoringData] = await Promise.all([
      getTaskRuns(requestedTaskId),
      getTaskMonitoring(requestedTaskId)
    ])
    if (requestedTaskId !== props.taskId) return
    runs.value = runData
    monitoring.value = monitoringData
    loadError.value = ''
  } catch (error) {
    if (requestedTaskId !== props.taskId) return
    const detail = error instanceof Error ? error.message : '未知错误'
    loadError.value = '运行监控暂时不可用：' + detail + '。已保存的执行与审查证据仍可正常查看。'
  } finally {
    if (!silent && requestedTaskId === props.taskId) loading.value = false
  }
}

function configurePolling(taskId: string) {
  stopPolling()
  if (!['planning', 'executing', 'reviewing'].includes(props.taskStatus)) return
  refreshTimer = setInterval(() => {
    if (props.taskId === taskId) void loadData(true)
  }, 4000)
}

function stopPolling() {
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = undefined
}

function formatPercent(value: number): string {
  return `${Math.round(value * 1000) / 10}%`
}

function getReviewsForVersion(version: ExecutionVersion): CodeReview[] {
  return reviewsByExecutionVersion.value.get(version) || []
}

function compareEvidenceTime(left: ExecutionVersion, right: ExecutionVersion): number {
  const leftTime = getTimestamp(left.timestamp)
  const rightTime = getTimestamp(right.timestamp)
  if (leftTime !== undefined && rightTime !== undefined && leftTime !== rightTime) {
    return leftTime - rightTime
  }
  return left.version - right.version
}

function findVersionBeforeReview(
  runVersions: ExecutionVersion[],
  review: CodeReview
): ExecutionVersion | undefined {
  const reviewTime = getTimestamp(review.timestamp)
  if (reviewTime === undefined) return undefined

  let target: ExecutionVersion | undefined
  for (const version of runVersions) {
    const versionTime = getTimestamp(version.timestamp)
    if (versionTime === undefined || versionTime > reviewTime) continue
    if (!target || compareEvidenceTime(target, version) <= 0) target = version
  }
  return target
}

function getTimestamp(value: Date | string): number | undefined {
  const timestamp = new Date(value).getTime()
  return Number.isFinite(timestamp) ? timestamp : undefined
}

function getReviewIssueCount(version: ExecutionVersion): number {
  return getReviewsForVersion(version).reduce((sum, review) => sum + review.issues.length, 0)
}

function getVerificationSummary(version: ExecutionVersion): {
  total: number
  passed: number
  failed: number
} {
  const results = version.verificationResults || []
  return {
    total: results.length,
    passed: results.filter(result => result.passed).length,
    failed: results.filter(result => !result.passed).length
  }
}

function getVerificationClassificationLabel(value: VerificationClassification): string {
  return {
    passed: '通过',
    new_failure: '新增失败',
    historical_failure: '历史失败',
    interactive_blocked: '交互阻塞',
    environment_blocked: '环境阻塞',
    waived: '限时豁免'
  }[value]
}

function getVerificationClassificationType(
  value: VerificationClassification
): 'success' | 'danger' | 'warning' | 'info' {
  if (value === 'passed') return 'success'
  if (value === 'historical_failure') return 'info'
  if (value === 'waived') return 'warning'
  return 'danger'
}

function getPhaseLabel(phase: string): string {
  const labels: Record<string, string> = {
    plan_generation: 'A 生成方案',
    plan_review: 'B / C 审查方案',
    plan_decision: 'A 汇总方案审查',
    plan_completion_repair: '修复方案输出格式',
    execution: 'A 实现与修复',
    code_review: 'B / C 代码审查',
    code_review_format_repair: '修复代码审查格式',
    final_summary: 'A 汇总最终结果',
    task_chat: '与 A 对话'
  }
  return labels[phase] || phase
}

function getRunTypeLabel(runType: string): string {
  return runType === 'plan' ? '方案' : runType === 'execute' ? '执行' : runType
}

function getRunStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    running: '运行中',
    paused: '待人工决策',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消'
  }
  return labels[status] || status
}

function getRunStatusType(status: string): 'success' | 'danger' | 'warning' | 'info' {
  if (status === 'completed') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'running' || status === 'paused') return 'warning'
  return 'info'
}

function getInvocationStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    running: '调用中',
    completed: '完成',
    failed: '失败',
    rejected: '拒绝',
    cancelled: '取消'
  }
  return labels[status] || status
}

function getInvocationStatusType(status: string): 'success' | 'danger' | 'warning' | 'info' {
  if (status === 'completed') return 'success'
  if (status === 'failed' || status === 'rejected') return 'danger'
  if (status === 'running') return 'warning'
  return 'info'
}

function getMessageTypeLabel(type: string): string {
  const labels: Record<string, string> = {
    action: '操作',
    review: '审查',
    decision: '决策'
  }
  return labels[type] || type
}

function getMessagePreview(content: string): string {
  const normalized = content.replace(/\s+/g, ' ').trim()
  return normalized.length > 92 ? normalized.slice(0, 92) + '…' : normalized
}

function stageMarker(state: StageState): string {
  if (state === 'completed') return '✓'
  if (state === 'active') return '•'
  if (state === 'attention') return '!'
  return '○'
}

function shortCommit(commit: string): string {
  return commit.slice(0, 10)
}

function shortSnapshot(snapshotId: string): string {
  return snapshotId.replace(/^sha256:/, '').slice(0, 12)
}

function formatDuration(duration = 0): string {
  if (duration < 1000) return duration + 'ms'
  if (duration < 60_000) return (duration / 1000).toFixed(1) + 's'
  return (duration / 60_000).toFixed(1) + 'm'
}

onBeforeUnmount(stopPolling)
</script>

<style scoped>
.execution-process {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  color: var(--el-text-color-primary);
}

.process-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.process-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.process-header h3,
.section-heading h4,
.evidence-block h5 {
  margin: 0;
}

.process-header h3 {
  font-size: 16px;
}

.process-header p {
  margin: 4px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.live-indicator {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--el-color-success);
  font-size: 12px;
  font-weight: 600;
}

.live-dot,
.activity-pulse {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--el-color-success);
  animation: process-pulse 1.8s ease-out infinite;
}

.task-state-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.stage-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}

.stage-item {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 7px 8px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.stage-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stage-marker {
  display: inline-flex;
  width: 17px;
  height: 17px;
  flex: 0 0 17px;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--el-fill-color);
  font-weight: 700;
}

.stage-completed {
  border-color: var(--el-color-success-light-7);
  background: var(--el-color-success-light-9);
  color: var(--el-color-success-dark-2);
}

.stage-active {
  border-color: var(--el-color-primary-light-5);
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-weight: 600;
}

.stage-attention {
  border-color: var(--el-color-warning-light-5);
  background: var(--el-color-warning-light-9);
  color: var(--el-color-warning-dark-2);
}

.current-activity {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 12px;
  border: 1px solid var(--el-color-success-light-7);
  border-radius: 8px;
  background: var(--el-color-success-light-9);
}

.current-activity strong {
  display: block;
  font-size: 13px;
}

.activity-meta {
  margin-top: 2px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.monitor-warning {
  margin: 0;
}

.process-section {
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
}

.efficiency-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.efficiency-card {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 5px;
  padding: 9px;
  border: 1px solid var(--el-border-color-extra-light);
  border-radius: 6px;
  background: var(--el-fill-color-extra-light);
}

.efficiency-card strong,
.efficiency-card span {
  font-size: 10px;
}

.efficiency-card b {
  color: var(--el-text-color-primary);
  font-size: 16px;
}

.efficiency-card > span {
  color: var(--el-text-color-secondary);
  line-height: 1.4;
}

.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 11px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-light);
}

.section-heading h4 {
  font-size: 13px;
}

.section-heading span {
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.run-list,
.invocation-list,
.process-message-list {
  display: flex;
  flex-direction: column;
}

.run-row,
.invocation-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 11px;
  border-bottom: 1px solid var(--el-border-color-extra-light);
}

.run-row:last-child,
.invocation-row:last-child {
  border-bottom: 0;
}

.run-status-dot {
  width: 8px;
  height: 8px;
  flex: 0 0 8px;
  margin-top: 5px;
  border-radius: 50%;
  background: var(--el-color-info);
}

.run-running,
.run-paused {
  background: var(--el-color-warning);
}

.run-completed {
  background: var(--el-color-success);
}

.run-failed {
  background: var(--el-color-danger);
}

.run-main,
.invocation-main,
.version-summary {
  min-width: 0;
  flex: 1;
}

.run-title {
  font-size: 12px;
  font-weight: 600;
}

.run-time,
.run-error,
.invocation-main span,
.invocation-side span {
  display: block;
  margin-top: 2px;
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.run-error,
.invocation-error {
  color: var(--el-color-danger) !important;
  word-break: break-word;
}

.agent-chip {
  display: inline-flex;
  width: 24px;
  height: 22px;
  flex: 0 0 24px;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
}

.agent-A {
  background: #7c3aed;
}

.agent-B {
  background: #d9467d;
}

.agent-C {
  background: #2563a8;
}

.invocation-main strong {
  display: block;
  font-size: 12px;
}

.invocation-side {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  align-items: flex-end;
}

.invocation-running {
  background: var(--el-color-primary-light-9);
}

.legacy-note,
.empty-evidence {
  padding: 11px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  line-height: 1.55;
}

.execution-version {
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.execution-version:last-child {
  border-bottom: 0;
}

.execution-version > summary {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 11px;
  cursor: pointer;
  list-style: none;
}

.execution-version > summary::-webkit-details-marker {
  display: none;
}

.execution-version > summary::after {
  content: '›';
  flex: 0 0 auto;
  color: var(--el-text-color-placeholder);
  font-size: 18px;
  transform: rotate(90deg);
  transition: transform 0.15s ease;
}

.execution-version[open] > summary::after {
  transform: rotate(-90deg);
}

.version-badge {
  display: inline-flex;
  min-width: 33px;
  height: 26px;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-size: 11px;
  font-weight: 700;
}

.version-summary strong,
.version-summary small {
  display: block;
}

.version-summary strong {
  font-size: 12px;
}

.version-summary small {
  margin-top: 2px;
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.version-evidence {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
}

.version-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 0 11px 12px;
}

.commit-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  padding: 7px 9px;
  border-radius: 5px;
  background: var(--el-fill-color-lighter);
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.commit-row code,
.verification-command {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.evidence-block h5 {
  margin-bottom: 5px;
  color: var(--el-text-color-regular);
  font-size: 11px;
}

.pre-wrap {
  white-space: pre-wrap;
  word-break: break-word;
}

.report-text {
  max-height: 220px;
  overflow: auto;
  padding: 8px 9px;
  border-radius: 5px;
  background: var(--el-fill-color-lighter);
  font-size: 11px;
  line-height: 1.55;
  scrollbar-gutter: stable;
}

.evidence-block pre,
.raw-evidence pre {
  max-height: 300px;
  margin: 0;
  overflow: auto;
  padding: 8px 9px;
  border-radius: 5px;
  background: #1f2937;
  color: #e5e7eb;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 10px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  scrollbar-gutter: stable;
}

.untracked-list {
  margin: 5px 0 0;
  padding-left: 20px;
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.verification-list,
.review-summary-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.verification-item {
  padding: 7px 8px;
  border-left: 3px solid var(--el-color-success);
  border-radius: 4px;
  background: var(--el-color-success-light-9);
}

.verification-failed {
  border-left-color: var(--el-color-danger);
  background: var(--el-color-danger-light-9);
}

.verification-header {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
}

.verification-duration {
  margin-left: auto;
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.verification-command {
  display: block;
  margin-top: 5px;
  padding: 4px 6px;
  overflow-x: auto;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.7);
  color: var(--el-text-color-regular);
  font-size: 10px;
  white-space: pre-wrap;
  word-break: break-word;
}

.verification-binding {
  margin-top: 5px;
  color: var(--el-text-color-secondary);
  font-family: var(--el-font-family-monospace, monospace);
  font-size: 10px;
  overflow-wrap: anywhere;
}

.review-summary-row {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 8px;
  border: 1px solid var(--el-border-color-extra-light);
  border-radius: 5px;
}

.review-summary-row strong,
.review-summary-row span {
  display: block;
}

.review-summary-row strong {
  font-size: 11px;
}

.review-summary-row div > span {
  margin-top: 2px;
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.raw-evidence {
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 5px;
}

.raw-evidence > summary {
  padding: 7px 9px;
  cursor: pointer;
  background: var(--el-fill-color-lighter);
  color: var(--el-text-color-regular);
  font-size: 10px;
  font-weight: 600;
}

.raw-evidence > pre,
.raw-evidence > .verification-command {
  border-radius: 0;
}

.verification-item .raw-evidence {
  margin-top: 6px;
}

.failure-evidence {
  border-color: var(--el-color-danger-light-7);
}

.process-message {
  border-bottom: 1px solid var(--el-border-color-extra-light);
}

.process-message:last-child {
  border-bottom: 0;
}

.process-message > summary {
  display: grid;
  grid-template-columns: auto auto 1fr;
  align-items: center;
  gap: 4px 7px;
  padding: 8px 10px;
  cursor: pointer;
  list-style: none;
}

.process-message > summary::-webkit-details-marker {
  display: none;
}

.process-message > summary strong,
.process-message > summary time,
.message-kind {
  font-size: 10px;
}

.message-kind {
  padding: 1px 5px;
  border-radius: 3px;
  background: var(--el-fill-color);
  color: var(--el-text-color-secondary);
}

.process-message > summary time {
  justify-self: end;
  color: var(--el-text-color-placeholder);
}

.message-preview {
  grid-column: 1 / -1;
  overflow: hidden;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.process-message-content {
  max-height: 260px;
  overflow: auto;
  padding: 8px 10px 10px;
  background: var(--el-fill-color-extra-light);
  font-size: 11px;
  line-height: 1.55;
  scrollbar-gutter: stable;
}

@keyframes process-pulse {
  0% {
    box-shadow: 0 0 0 0 rgba(103, 194, 58, 0.45);
  }
  70% {
    box-shadow: 0 0 0 7px rgba(103, 194, 58, 0);
  }
  100% {
    box-shadow: 0 0 0 0 rgba(103, 194, 58, 0);
  }
}

@media (max-width: 1320px) {
  .stage-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .version-evidence {
    align-items: flex-end;
    flex-direction: column;
  }

  .efficiency-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
