<template>
  <div v-if="codeReviews.length > 0" class="review-panel">
    <div class="review-panel-header">
      <span>代码审查</span>
      <div class="review-stats">
        <el-tag :type="totalIssues > 0 ? 'warning' : 'success'" size="small">
          {{ totalIssues }} 个问题
        </el-tag>
        <el-tag v-if="adoptedCount > 0" type="success" size="small">采纳 {{ adoptedCount }}</el-tag>
        <el-tag v-if="rejectedCount > 0" type="danger" size="small"
          >拒绝 {{ rejectedCount }}</el-tag
        >
        <el-tag v-if="deferredCount > 0" type="info" size="small">稍后 {{ deferredCount }}</el-tag>
        <el-tag v-if="undecidedCount > 0" type="warning" size="small"
          >待决策 {{ undecidedCount }}</el-tag
        >
        <el-tag v-if="openCount > 0" type="warning" size="small">未解决 {{ openCount }}</el-tag>
        <el-tag v-if="resolvedCount > 0" type="success" size="small"
          >已解决 {{ resolvedCount }}</el-tag
        >
        <el-tag v-if="waivedCount > 0" type="info" size="small"
          >已豁免 {{ waivedCount }}</el-tag
        >
      </div>
    </div>
    <div class="review-panel-content">
      <div
        v-for="(review, rIdx) in codeReviews"
        :key="review.id || rIdx"
        class="review-item"
        :class="{ 'review-invalidated': review.invalidatedAt }"
      >
        <div class="review-agent">
          <span class="agent-badge" :class="`agent-${review.agent}`">
            {{ getAgentLabel(review.agent) }}
          </span>
          <el-tag v-if="review.invalidatedAt" type="info" size="small">快照已失效</el-tag>
          <span v-if="review.overallAssessment" class="review-assessment">
            {{ review.overallAssessment }}
          </span>
        </div>
        <div v-if="review.invalidatedAt" class="review-invalidation">
          {{ review.invalidatedReason || '工作区快照或人工指导已变化，本次审查仅供审计。' }}
        </div>
        <div v-if="review.issues.length > 0" class="review-issues">
          <div
            v-for="(issue, iIdx) in review.issues"
            :key="issue.id || iIdx"
            class="issue-item"
            :class="[`severity-${issue.severity}`, { 'issue-decided': issue.decision }]"
          >
            <div class="issue-header">
              <el-tag :type="getSeverityType(issue.severity)" size="small">
                {{ issue.severity }}
              </el-tag>
              <el-tag :type="getLifecycleTagType(issue)" size="small" class="lifecycle-tag">
                {{ getLifecycleLabel(issue) }}
              </el-tag>
              <span v-if="issue.file" class="issue-file">{{ issue.file }}</span>
              <span v-if="issue.line" class="issue-line">:{{ issue.line }}</span>
              <!-- 已决策标签 -->
              <el-tag
                v-if="issue.decision"
                :type="getDecisionTagType(issue.decision)"
                size="small"
                class="decision-tag"
              >
                {{ getDecisionLabel(issue.decision) }}
              </el-tag>
            </div>
            <div class="issue-description">{{ issue.description }}</div>
            <div v-if="issue.suggestion" class="issue-suggestion">💡 {{ issue.suggestion }}</div>
            <div v-if="issue.sources?.length" class="issue-sources">
              来源：{{ formatIssueSources(issue) }}
            </div>
            <div v-if="issue.resolutionEvidence" class="issue-resolution">
              ✅ 解决证据：{{ formatResolutionEvidence(issue) }}
            </div>
            <!-- 已决策时显示 comment -->
            <div v-if="issue.decision && issue.comment" class="issue-comment">
              💬 {{ issue.comment }}
            </div>

            <!-- 未决策：操作按钮 + comment 输入 -->
            <template v-if="canDecide(review, issue)">
              <div class="issue-actions">
                <el-button
                  size="small"
                  type="success"
                  :loading="deciding === `${rIdx}-${iIdx}`"
                  @click="handleDecision(rIdx, iIdx, 'adopted')"
                >
                  采纳
                </el-button>
                <el-button
                  size="small"
                  type="danger"
                  :loading="deciding === `${rIdx}-${iIdx}`"
                  @click="handleDecision(rIdx, iIdx, 'rejected')"
                >
                  拒绝
                </el-button>
                <el-button
                  size="small"
                  :loading="deciding === `${rIdx}-${iIdx}`"
                  @click="handleDecision(rIdx, iIdx, 'deferred')"
                >
                  稍后
                </el-button>
              </div>
              <!-- comment 输入框（点击按钮后展开） -->
              <div v-if="activeCommentKey === `${rIdx}-${iIdx}`" class="comment-input-row">
                <el-input
                  v-model="commentText"
                  size="small"
                  placeholder="添加备注（可选）"
                  @keyup.enter="submitWithComment(rIdx, iIdx)"
                />
                <el-button
                  size="small"
                  type="primary"
                  :loading="deciding === `${rIdx}-${iIdx}`"
                  @click="submitWithComment(rIdx, iIdx)"
                >
                  确认
                </el-button>
              </div>
            </template>
          </div>
        </div>
        <div v-else class="review-no-issues">
          <el-icon><CircleCheck /></el-icon>
          没有发现重大问题
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { CircleCheck } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { getAgentLabel } from '../utils/status.js'
import { controlFetch } from '../services/control-session.js'
import type { AgentRole, CodeIssue, CodeReview as TaskCodeReview } from '../types/task.js'

type CodeReview = Omit<TaskCodeReview, 'id' | 'timestamp'> & {
  id?: string
  timestamp?: Date
}

const props = withDefaults(
  defineProps<{
    codeReviews: CodeReview[]
    taskId: string
    taskStatus?: string
  }>(),
  {
    taskStatus: '',
  }
)

const emit = defineEmits<{
  decision: [reviewIndex: number, issueIndex: number, decision: string, comment?: string]
}>()

const deciding = ref<string | null>(null)
const activeCommentKey = ref<string | null>(null)
const commentText = ref('')
const pendingDecision = ref<{ rIdx: number; iIdx: number; decision: string } | null>(null)

const totalIssues = computed(() => props.codeReviews.reduce((sum, r) => sum + r.issues.length, 0))

const allIssues = computed(() => props.codeReviews.flatMap(r => r.issues))
const adoptedCount = computed(() => allIssues.value.filter(i => i.decision === 'adopted').length)
const rejectedCount = computed(() => allIssues.value.filter(i => i.decision === 'rejected').length)
const deferredCount = computed(() => allIssues.value.filter(i => i.decision === 'deferred').length)
const undecidedCount = computed(() => allIssues.value.filter(i => !i.decision).length)
const openCount = computed(
  () =>
    allIssues.value.filter(issue => {
      const status = getLifecycleStatus(issue)
      return status === 'open' || status === 'reopened'
    }).length
)
const resolvedCount = computed(
  () => allIssues.value.filter(issue => getLifecycleStatus(issue) === 'resolved').length
)
const waivedCount = computed(
  () => allIssues.value.filter(issue => getLifecycleStatus(issue) === 'waived').length
)
const latestRunId = computed(() =>
  props.codeReviews
    .map(review => review.runId)
    .filter((runId): runId is string => Boolean(runId))
    .at(-1)
)

function canDecide(review: CodeReview, issue: CodeIssue): boolean {
  return (
    props.taskStatus === 'reviewing' &&
    review.runId === latestRunId.value &&
    !review.invalidatedAt &&
    issue.source !== 'verification' &&
    (!issue.decision || issue.decision === 'deferred')
  )
}

function getLifecycleStatus(issue: CodeIssue) {
  return issue.status || (issue.decision === 'rejected' ? 'waived' : 'open')
}

function getLifecycleTagType(issue: CodeIssue): 'danger' | 'warning' | 'info' | 'success' {
  switch (getLifecycleStatus(issue)) {
    case 'resolved':
      return 'success'
    case 'waived':
      return 'info'
    case 'reopened':
      return 'danger'
    default:
      return 'warning'
  }
}

function getLifecycleLabel(issue: CodeIssue): string {
  switch (getLifecycleStatus(issue)) {
    case 'resolved':
      return '已解决'
    case 'waived':
      return '已豁免'
    case 'reopened':
      return '重新打开'
    default:
      return '未解决'
  }
}

function formatIssueSources(issue: CodeIssue): string {
  const labels = (issue.sources || []).map(source => {
    if (source.source === 'verification') return `Verification/${source.verificationName || 'required'}`
    return `Reviewer ${source.agent}`
  })
  return [...new Set(labels)].join('、')
}

function formatResolutionEvidence(issue: CodeIssue): string {
  const evidence = issue.resolutionEvidence
  if (!evidence) return ''
  const parts: string[] = []
  if (evidence.executionVersion !== undefined) parts.push(`执行版本 v${evidence.executionVersion}`)
  if (evidence.snapshotId) parts.push(`snapshot ${evidence.snapshotId.slice(0, 20)}`)
  if (evidence.reviewerRoles?.length) {
    parts.push(`Reviewer ${evidence.reviewerRoles.map(role => getAgentLabel(role as AgentRole)).join('/')}`)
  }
  if (evidence.verificationNames?.length) {
    parts.push(`Verification ${evidence.verificationNames.join('/')}`)
  }
  return parts.join(' · ')
}

function getSeverityType(severity: string): 'danger' | 'warning' | 'info' | 'success' {
  switch (severity) {
    case 'critical':
      return 'danger'
    case 'major':
      return 'warning'
    case 'minor':
      return 'info'
    default:
      return 'success'
  }
}

function getDecisionTagType(decision: string): 'success' | 'danger' | 'info' {
  switch (decision) {
    case 'adopted':
      return 'success'
    case 'rejected':
      return 'danger'
    case 'deferred':
      return 'info'
    default:
      return 'info'
  }
}

function getDecisionLabel(decision: string): string {
  switch (decision) {
    case 'adopted':
      return '已采纳'
    case 'rejected':
      return '已拒绝'
    case 'deferred':
      return '稍后处理'
    default:
      return decision
  }
}

function handleDecision(reviewIndex: number, issueIndex: number, decision: string) {
  // 展开 comment 输入框，记录待提交的决策
  pendingDecision.value = { rIdx: reviewIndex, iIdx: issueIndex, decision }
  activeCommentKey.value = `${reviewIndex}-${issueIndex}`
  commentText.value = ''
}

async function submitWithComment(reviewIndex: number, issueIndex: number) {
  const pending = pendingDecision.value
  if (!pending) return

  const decision = pending.decision
  const key = `${reviewIndex}-${issueIndex}`
  deciding.value = key

  try {
    const res = await controlFetch(`/api/v1/tasks/${props.taskId}/review-decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reviewId: props.codeReviews[reviewIndex]?.id,
        issueId: props.codeReviews[reviewIndex]?.issues[issueIndex]?.id,
        reviewIndex,
        issueIndex,
        decision,
        comment: commentText.value || undefined,
      }),
    })
    const data = await res.json()
    if (data.success) {
      ElMessage.success(
        `已${decision === 'adopted' ? '采纳' : decision === 'rejected' ? '拒绝' : '标记稍后'}`
      )
      emit('decision', reviewIndex, issueIndex, decision, commentText.value || undefined)
      // 关闭 comment 输入
      activeCommentKey.value = null
      commentText.value = ''
      pendingDecision.value = null
    } else {
      ElMessage.error(data.error || '操作失败')
    }
  } catch {
    ElMessage.error('网络错误')
  } finally {
    deciding.value = null
  }
}
</script>

<style scoped>
.review-panel {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  margin: 12px 0;
  overflow: hidden;
}

.review-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  font-weight: 500;
  font-size: 14px;
}

.review-stats {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.review-panel-content {
  padding: 8px;
}

.review-item {
  margin-bottom: 12px;
}

.review-item.review-invalidated {
  opacity: 0.65;
}

.review-invalidation {
  margin: -2px 0 8px;
  padding: 6px 8px;
  border-radius: 4px;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color-light);
  font-size: 12px;
}

.review-agent {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.agent-badge {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  color: #fff;
}

.agent-A {
  background: #7c3aed;
}
.agent-B {
  background: #ec4899;
}
.agent-C {
  background: #3b82f6;
}

.review-assessment {
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.review-issues {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.issue-item {
  padding: 8px 12px;
  border-radius: 6px;
  border-left: 3px solid var(--el-border-color);
  background: var(--el-fill-color-blank);
}

.issue-item.issue-decided {
  opacity: 0.85;
}

.issue-item.severity-critical {
  border-left-color: var(--el-color-danger);
}
.issue-item.severity-major {
  border-left-color: var(--el-color-warning);
}
.issue-item.severity-minor {
  border-left-color: var(--el-color-info);
}
.issue-item.severity-info {
  border-left-color: var(--el-color-success);
}

.issue-header {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  flex-wrap: wrap;
}

.issue-file {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  font-family: monospace;
}

.issue-line {
  font-size: 12px;
  color: var(--el-text-color-placeholder);
}

.decision-tag {
  margin-left: auto;
}

.issue-description {
  font-size: 13px;
  margin-bottom: 4px;
}

.issue-suggestion {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}

.issue-sources,
.issue-resolution {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 4px;
}

.issue-resolution {
  color: var(--el-color-success);
}

.issue-comment {
  font-size: 12px;
  color: var(--el-color-info);
  margin-bottom: 4px;
  padding: 4px 8px;
  background: var(--el-color-info-light-9);
  border-radius: 4px;
}

.issue-actions {
  display: flex;
  gap: 6px;
}

.comment-input-row {
  display: flex;
  gap: 6px;
  margin-top: 8px;
  align-items: center;
}

.review-no-issues {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px;
  color: var(--el-color-success);
  font-size: 13px;
}
</style>
