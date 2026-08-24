<template>
  <div class="task-console">
    <el-container>
      <!-- 左侧任务列表 -->
      <TaskList
        :class="{ 'mobile-hidden': !!selectedTask }"
        :tasks="tasks"
        :selected-task-id="selectedTask?.id"
        :loading="loadingTasks"
        :has-more="hasMoreTasks"
        @create="showCreateDialog = true"
        @select="selectTask"
        @search="handleSearch"
        @load-more="loadMoreTasks"
      />

      <!-- 右侧聊天区域 -->
      <el-main class="chat-main" :class="{ 'mobile-hidden': !selectedTask }">
        <div
          v-if="selectedTask"
          class="chat-container"
          :class="{ 'conversation-focus': conversationFocus }"
        >
          <div class="mobile-back-bar">
            <el-button text :icon="ArrowLeft" @click="closeMobileDetail"
              >返回任务列表</el-button
            >
          </div>
          <!-- 任务头部 -->
          <TaskHeader
            :task="selectedTask"
            :generating="generating"
            :stopping="stopping"
            @generate-plan="handleGeneratePlan"
            @stop="handleStopTask"
            @approve="showApproveDialog = true"
            @execute="handleStartExecution"
            @rework="handleRequestChanges"
            @complete="handleCompleteTask"
            @delete="handleDeleteTask"
            @retry="handleRetryExecution"
            @rollback-retry="handleRollbackRetry"
            @clean-retry="handleCleanRetry"
            @commit="handleCommit"
            @rollback="handleRollback"
            @view-runs="handleViewRuns"
            @cleanup-worktree="handleCleanupWorktree"
          />

          <!-- 需求描述 -->
          <div class="requirement-box">
            <div class="requirement-label">需求</div>
            <div class="requirement-text">{{ selectedTask.requirement }}</div>
          </div>

          <div
            class="workspace-switcher"
            role="tablist"
            aria-label="任务详情视图"
          >
            <button
              type="button"
              role="tab"
              :aria-selected="activeWorkspacePane === 'conversation'"
              :class="{ active: activeWorkspacePane === 'conversation' }"
              @click="activeWorkspacePane = 'conversation'"
            >
              历史消息
              <span>{{ selectedTask.messages.length }}</span>
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="activeWorkspacePane === 'process'"
              :class="{ active: activeWorkspacePane === 'process' }"
              @click="activeWorkspacePane = 'process'"
            >
              执行过程
              <span>{{
                selectedTask.executionVersions.length +
                selectedTask.codeReviews.length
              }}</span>
            </button>
          </div>

          <div
            class="task-detail-workspace"
            :class="'show-' + activeWorkspacePane"
          >
            <!-- 历史消息独立占满可用高度，不再被其他详情面板挤压。 -->
            <section class="conversation-panel" aria-label="历史消息">
              <header class="panel-heading conversation-heading">
                <div>
                  <strong>历史消息</strong>
                  <span>{{ selectedTask.messages.length }} 条完整记录</span>
                </div>
                <div class="message-scroll-actions">
                  <el-button size="small" text :icon="Top" @click="scrollToTop"
                    >最早</el-button
                  >
                  <el-button
                    size="small"
                    text
                    :icon="Bottom"
                    @click="scrollToBottom"
                    >最新</el-button
                  >
                  <el-button
                    size="small"
                    text
                    :icon="FullScreen"
                    @click="conversationFocus = !conversationFocus"
                  >
                    {{ conversationFocus ? '退出专注' : '专注查看' }}
                  </el-button>
                </div>
              </header>
              <MessageList
                ref="messageListRef"
                class="conversation-messages"
                :messages="selectedTask.messages"
                :generating="generating"
                :expanded-messages="expandedMessages"
                @toggle-expand="toggleExpand"
              />
              <ChatInput :sending="sendingMessage" @send="sendChatMessage" />
            </section>

            <!-- 执行过程拥有独立滚动区，直接展示历史任务也具备的持久化证据。 -->
            <aside class="process-panel" aria-label="执行过程与任务证据">
              <div class="process-panel-scroll">
                <ExecutionProcessPanel
                  :task-id="String(selectedTask.id)"
                  :task-status="selectedTask.status"
                  :current-iteration="selectedTask.currentIteration"
                  :current-agent="selectedTask.currentAgent"
                  :execution-versions="selectedTask.executionVersions"
                  :code-reviews="selectedTask.codeReviews"
                  :messages="selectedTask.messages"
                  :path-policy="selectedTask.pathPolicy"
                  :verification-waiver="selectedTask.verificationWaiver"
                />

                <TaskDependencyPanel
                  :task-id="String(selectedTask.id)"
                  :initial-state="selectedTask.dependencyState"
                />

                <EvidenceReferencePanel
                  :task-id="String(selectedTask.id)"
                  :task-status="selectedTask.status"
                  :auto-execute="selectedTask.autoExecute"
                  :is-executing="selectedTask.isExecuting"
                />

                <DraftDeliveryPanel
                  :task-id="String(selectedTask.id)"
                  :task-status="selectedTask.status"
                />

                <details
                  v-if="
                    selectedTask.codeReviews &&
                    selectedTask.codeReviews.length > 0
                  "
                  class="supporting-details"
                  :open="selectedTask.status === 'reviewing'"
                >
                  <summary>
                    完整代码审查
                    <span>{{ selectedTask.codeReviews.length }} 次</span>
                  </summary>
                  <ReviewPanel
                    :code-reviews="selectedTask.codeReviews"
                    :task-id="String(selectedTask.id)"
                    :task-status="selectedTask.status"
                  />
                </details>

                <details
                  v-if="
                    selectedTask.planVersions &&
                    selectedTask.planVersions.length > 1
                  "
                  class="supporting-details"
                >
                  <summary>
                    方案版本对比
                    <span>{{ selectedTask.planVersions.length }} 个版本</span>
                  </summary>
                  <PlanDiff
                    :plan-versions="selectedTask.planVersions"
                    :final-plan="selectedTask.finalPlan"
                  />
                </details>

                <TaskTimeline
                  v-if="
                    selectedTask.messages && selectedTask.messages.length > 0
                  "
                  :messages="selectedTask.messages"
                />

                <TokenCostTrend
                  v-if="
                    selectedTask.tokenUsage &&
                    selectedTask.tokenUsage.length > 0
                  "
                  :token-usage="selectedTask.tokenUsage"
                />

                <AgentConfigPanel
                  v-if="
                    selectedTask.agentConfig &&
                    selectedTask.agentConfig.length > 0
                  "
                  :task-id="String(selectedTask.id)"
                  :agent-config="selectedTask.agentConfig"
                />

                <VerificationProfileEditor
                  v-if="verificationProfileProjectPath"
                  :project-path="verificationProfileProjectPath"
                  :readonly="
                    selectedTask.isExecuting ||
                    ['executing', 'reviewing'].includes(selectedTask.status)
                  "
                />
                <el-alert
                  v-else-if="selectedTask.workspaceMode === 'worktree'"
                  class="verification-profile-path-error"
                  type="error"
                  :closable="false"
                  show-icon
                  title="无法确定源仓库 Verification Profile"
                  description="该 worktree 任务缺少 sourceProjectPath。为避免错误读写 worktree 路径下的配置，Verification Profile 已禁用。"
                />
                <TaskRecommendationPanel
                  v-if="verificationProfileProjectPath"
                  :project-path="verificationProfileProjectPath"
                />
              </div>
            </aside>
          </div>
        </div>

        <!-- 未选择任务 -->
        <div v-else class="no-task-selected">
          <el-empty description="请选择一个任务或创建新任务" />
        </div>
      </el-main>
    </el-container>

    <!-- WebSocket 连接状态 -->
    <div v-if="selectedTask && !wsConnected" class="ws-status">
      <el-alert type="warning" :closable="false" show-icon>
        <template #title>
          <span>WebSocket 连接断开，实时更新不可用</span>
          <el-button
            type="primary"
            size="small"
            @click="wsReconnect"
            style="margin-left: 12px"
          >
            重新连接
          </el-button>
        </template>
      </el-alert>
    </div>

    <!-- 创建任务对话框 -->
    <CreateTaskDialog
      v-model="showCreateDialog"
      :loading="loading"
      :projects="projects"
      :loading-projects="loadingProjects"
      :dependency-candidates="taskDependencyCandidates"
      @create="handleCreateTask"
    />

    <!-- 人工确认对话框 -->
    <ApproveDialog
      v-model="showApproveDialog"
      :loading="loading"
      @approve="handleApprove"
    />

    <!-- 运行记录对话框 -->
    <RunDetailDialog
      v-if="selectedTask"
      v-model="showRunsDialog"
      :task-id="String(selectedTask.id)"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Top, Bottom, ArrowLeft, FullScreen } from '@element-plus/icons-vue'
import { useTaskApi, ApiError } from '../composables/useTaskApi.js'
import { useTaskWebSocket } from '../composables/useTaskWebSocket.js'
import TaskList from '../components/TaskList.vue'
import TaskHeader from '../components/TaskHeader.vue'
import MessageList from '../components/MessageList.vue'
import ExecutionProcessPanel from '../components/ExecutionProcessPanel.vue'
import TaskDependencyPanel from '../components/TaskDependencyPanel.vue'
import EvidenceReferencePanel from '../components/EvidenceReferencePanel.vue'
import DraftDeliveryPanel from '../components/DraftDeliveryPanel.vue'
import VerificationProfileEditor from '../components/VerificationProfileEditor.vue'
import TaskRecommendationPanel from '../components/TaskRecommendationPanel.vue'
import ChatInput from '../components/ChatInput.vue'
import CreateTaskDialog from '../components/CreateTaskDialog.vue'
import ApproveDialog from '../components/ApproveDialog.vue'
import ReviewPanel from '../components/ReviewPanel.vue'
import TaskTimeline from '../components/TaskTimeline.vue'
import PlanDiff from '../components/PlanDiff.vue'
import TokenCostTrend from '../components/TokenCostTrend.vue'
import AgentConfigPanel from '../components/AgentConfigPanel.vue'
import RunDetailDialog from '../components/RunDetailDialog.vue'
import type {
  TaskStatus,
  TaskSession,
  CreateTaskRequest
} from '../types/task.js'
import { createTaskSelectionGuard } from '../utils/taskSelectionGuard.js'
import { getVerificationProfileProjectPath } from '../utils/verificationProfile.js'

const {
  loading,
  listTasks,
  getTask,
  createTask,
  deleteTask,
  generatePlan,
  stopTask,
  approvePlan,
  startExecution,
  addExecutionGuidance,
  completeTask,
  chatWithA,
  getProjects,
  commitTask,
  rollbackTask,
  cleanupTaskWorktree
} = useTaskApi()
const {
  connected: wsConnected,
  error: wsError,
  reconnect: wsReconnect,
  subscribeTask,
  unsubscribeTask
} = useTaskWebSocket()

// 状态
const tasks = ref<TaskSession[]>([])
const selectedTask = ref<TaskSession | null>(null)
const verificationProfileProjectPath = computed(() =>
  getVerificationProfileProjectPath(selectedTask.value)
)
const generating = ref(false)
const loadingTasks = ref(false)
const searchQuery = ref('')
const currentPage = ref(1)
const totalTasks = ref(0)
const totalPages = ref(0)
const hasMoreTasks = computed(() => currentPage.value < totalPages.value)
const taskDependencyCandidates = computed(() =>
  tasks.value.map((task) => ({
    id: String(task.id),
    name: task.name,
    status: task.status,
    ...(task.projectName ? { projectName: task.projectName } : {}),
    ...(task.projectPath ? { projectPath: task.projectPath } : {})
  }))
)
let taskListRequestSequence = 0
const taskSelectionGuard = createTaskSelectionGuard()
let searchTimer: ReturnType<typeof setTimeout> | undefined
const expandedMessages = ref<Record<string, boolean>>({})
const stopping = ref(false)
const messageListRef = ref<InstanceType<typeof MessageList> | null>(null)
const sendingMessage = ref(false)
const activeWorkspacePane = ref<'conversation' | 'process'>('conversation')
const conversationFocus = ref(false)

// 项目相关
const projects = ref<
  Array<{
    name: string
    path: string
    isGitRepo: boolean
    currentBranch?: string
  }>
>([])
const loadingProjects = ref(false)

// 对话框状态
const showCreateDialog = ref(false)
const showApproveDialog = ref(false)
const showRunsDialog = ref(false)

// 监听选中任务变化，滚动到底部
watch(
  () => selectedTask.value?.messages?.length,
  () => {
    nextTick(() => {
      scrollToBottom()
    })
  }
)

// 监听 WebSocket 错误
watch(wsError, (newError) => {
  if (newError) {
    ElMessage.error(`WebSocket 错误: ${newError}`)
    wsError.value = null
  }
})

// 错误处理
function handleError(err: unknown, fallbackMessage: string = '操作失败'): void {
  if (err instanceof ApiError) {
    ElMessage.error(err.message)
  } else if (err instanceof Error) {
    ElMessage.error(err.message || fallbackMessage)
  } else {
    ElMessage.error(fallbackMessage)
  }
  console.error('[TaskConsole]', err)
}

function handleSearch(query: string) {
  searchQuery.value = query
  taskListRequestSequence++
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => loadTasks(true), 200)
}

function syncTaskSummary(task: TaskSession) {
  const index = tasks.value.findIndex(
    (item) => String(item.id) === String(task.id)
  )
  if (index < 0) return
  tasks.value[index] = {
    ...tasks.value[index],
    status: task.status,
    isExecuting: task.isExecuting,
    currentAgent: task.currentAgent,
    currentIteration: task.currentIteration,
    finalPlan: task.finalPlan,
    updatedAt: task.updatedAt
  }
}

// 方法
function toggleExpand(messageId: string) {
  expandedMessages.value[messageId] = !expandedMessages.value[messageId]
}

function scrollToBottom() {
  messageListRef.value?.scrollToBottom()
}

function scrollToTop() {
  messageListRef.value?.scrollToTop()
}

function closeMobileDetail() {
  taskSelectionGuard.clear()
  unsubscribeTask()
  selectedTask.value = null
  generating.value = false
  activeWorkspacePane.value = 'conversation'
  conversationFocus.value = false
}

async function loadTasks(reset = true) {
  const requestSequence = ++taskListRequestSequence
  loadingTasks.value = true
  if (reset) currentPage.value = 1
  try {
    const result = await listTasks({
      page: currentPage.value,
      limit: 50,
      summary: true,
      ...(searchQuery.value ? { search: searchQuery.value } : {})
    })
    if (requestSequence !== taskListRequestSequence) return
    if (reset) {
      tasks.value = result.tasks
    } else {
      tasks.value = [...tasks.value, ...result.tasks]
    }
    totalTasks.value = result.total
    totalPages.value = result.totalPages
  } catch (err) {
    if (requestSequence !== taskListRequestSequence) return
    handleError(err, '加载任务列表失败')
  } finally {
    if (requestSequence === taskListRequestSequence) loadingTasks.value = false
  }
}

async function loadMoreTasks() {
  if (!hasMoreTasks.value || loadingTasks.value) return
  currentPage.value++
  await loadTasks(false)
}

async function loadProjects() {
  loadingProjects.value = true
  try {
    projects.value = await getProjects()
  } catch (err) {
    handleError(err, '加载项目列表失败')
  } finally {
    loadingProjects.value = false
  }
}

async function selectTask(task: TaskSession) {
  const taskId = String(task.id)
  const selection = taskSelectionGuard.begin(taskId)
  const switchingTask = String(selectedTask.value?.id || '') !== taskId
  unsubscribeTask()
  if (switchingTask) {
    selectedTask.value = null
    generating.value = false
    activeWorkspacePane.value = 'conversation'
    conversationFocus.value = false
  }
  try {
    const loadedTask = await getTask(taskId)
    if (!taskSelectionGuard.isCurrent(selection)) return
    if (String(loadedTask.id) !== taskId) {
      throw new Error('任务详情响应与当前选择不匹配')
    }
    selectedTask.value = loadedTask
    generating.value = loadedTask.isExecuting

    subscribeTask(
      taskId,
      (updatedTask) => {
        if (
          !taskSelectionGuard.isCurrent(selection) ||
          String(updatedTask.id) !== taskId
        ) {
          return
        }
        selectedTask.value = updatedTask
        generating.value = updatedTask.isExecuting
        syncTaskSummary(updatedTask)
        nextTick(() => scrollToBottom())
      },
      (newMessage) => {
        if (
          taskSelectionGuard.isCurrent(selection) &&
          String(selectedTask.value?.id || '') === taskId &&
          selectedTask.value
        ) {
          selectedTask.value.messages.push(newMessage)
          nextTick(() => scrollToBottom())
        }
      },
      (newStatus) => {
        if (
          taskSelectionGuard.isCurrent(selection) &&
          String(selectedTask.value?.id || '') === taskId &&
          selectedTask.value
        ) {
          selectedTask.value.status = newStatus as TaskStatus
          generating.value =
            newStatus === 'planning' || newStatus === 'executing'
          syncTaskSummary(selectedTask.value)
        }
      }
    )
  } catch (err) {
    if (!taskSelectionGuard.isCurrent(selection)) return
    handleError(err, '加载任务详情失败')
  }
}

async function sendChatMessage(message: string) {
  if (!selectedTask.value) return
  sendingMessage.value = true
  try {
    await chatWithA(String(selectedTask.value.id), message)
  } catch (err) {
    handleError(err, '发送消息失败')
  } finally {
    sendingMessage.value = false
  }
}

async function handleCreateTask(data: CreateTaskRequest) {
  try {
    await createTask(data)
    showCreateDialog.value = false
    await loadTasks()
    ElMessage.success('任务创建成功')
  } catch (err) {
    handleError(err, '创建任务失败')
  }
}

async function handleGeneratePlan() {
  if (!selectedTask.value) return
  generating.value = true
  try {
    await generatePlan(String(selectedTask.value.id))
  } catch (err) {
    generating.value = false
    handleError(err, '生成方案失败')
  }
}

async function handleStopTask() {
  if (!selectedTask.value) return
  stopping.value = true
  try {
    await stopTask(String(selectedTask.value.id))
    generating.value = false
    await selectTask(selectedTask.value)
    ElMessage.success('任务已停止')
  } catch (err) {
    handleError(err, '停止任务失败')
  } finally {
    stopping.value = false
  }
}

async function handleApprove(data: { approved: boolean; feedback: string }) {
  if (!selectedTask.value) return
  try {
    await approvePlan(
      String(selectedTask.value.id),
      data.approved,
      data.feedback
    )
    showApproveDialog.value = false
    await selectTask(selectedTask.value)
    ElMessage.success(data.approved ? '方案已批准' : '方案已拒绝')
  } catch (err) {
    handleError(err, '审批方案失败')
  }
}

async function handleStartExecution() {
  if (!selectedTask.value) return
  try {
    await startExecution(String(selectedTask.value.id))
    await selectTask(selectedTask.value)
    ElMessage.success('执行已启动')
  } catch (err) {
    handleError(err, '启动执行失败')
  }
}

async function handleCompleteTask() {
  if (!selectedTask.value) return
  try {
    await completeTask(String(selectedTask.value.id))
    await selectTask(selectedTask.value)
    await loadTasks()
    ElMessage.success('任务已完成')
  } catch (err) {
    handleError(err, '完成任务失败')
  }
}

async function handleRequestChanges() {
  if (!selectedTask.value) return
  const taskId = String(selectedTask.value.id)
  try {
    const { value: guidance } = await ElMessageBox.prompt(
      '说明必须修改的内容。该反馈会以最高优先级传给 A，并触发新一轮验证与 B/C 审查。',
      '要求修改',
      {
        confirmButtonText: '开始返工',
        cancelButtonText: '取消',
        inputType: 'textarea',
        inputPlaceholder: '请输入具体、可验收的修改要求',
        inputValidator: (value) => (value.trim() ? true : '修改要求不能为空')
      }
    )
    await addExecutionGuidance(taskId, guidance.trim())
    await startExecution(taskId, 'current')
    await selectTask(selectedTask.value)
    ElMessage.success('已按人工验收意见启动新一轮修改')
  } catch (err) {
    if (err !== 'cancel') handleError(err, '启动返工失败')
  }
}

async function handleDeleteTask() {
  if (!selectedTask.value) return
  try {
    await ElMessageBox.confirm(
      '确定要删除这个任务吗？此操作不可恢复。',
      '确认删除',
      {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
    await deleteTask(String(selectedTask.value.id))
    taskSelectionGuard.clear()
    unsubscribeTask()
    selectedTask.value = null
    await loadTasks()
    ElMessage.success('任务已删除')
  } catch (err) {
    if (err !== 'cancel') {
      handleError(err, '删除任务失败')
    }
  }
}

async function handleCleanupWorktree() {
  if (!selectedTask.value) return
  const taskId = String(selectedTask.value.id)
  try {
    await ElMessageBox.confirm(
      '将验证并移除这个任务的受管 worktree。若仍有未提交变更，系统会拒绝并要求再次明确确认。',
      '清理 Worktree',
      {
        confirmButtonText: '安全清理',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
    try {
      await cleanupTaskWorktree(taskId, false)
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) throw error
      await ElMessageBox.confirm(
        'Worktree 仍有未提交变更。强制清理会永久删除该隔离现场中的未提交文件，是否继续？',
        '强制清理 Worktree',
        {
          confirmButtonText: '确认永久删除',
          cancelButtonText: '取消',
          type: 'error'
        }
      )
      await cleanupTaskWorktree(taskId, true)
    }
    await selectTask(selectedTask.value)
    ElMessage.success('Worktree 已安全清理')
  } catch (error) {
    if (error !== 'cancel') handleError(error, '清理 Worktree 失败')
  }
}

async function handleRetryExecution() {
  if (!selectedTask.value) return
  const taskId = String(selectedTask.value.id)
  try {
    await startExecution(taskId, 'current')
    await selectTask(selectedTask.value)
    ElMessage.success('已重新开始执行（保留当前变更继续修复）')
  } catch (err) {
    handleError(err, '重试执行失败')
  }
}

async function handleRollbackRetry() {
  if (!selectedTask.value) return
  const taskId = String(selectedTask.value.id)
  try {
    await ElMessageBox.confirm(
      '将回滚所有任务变更到基准 commit，然后重新开始执行。',
      '回滚后重试',
      { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' }
    )
    await startExecution(taskId, 'rollback')
    await selectTask(selectedTask.value)
    ElMessage.success('已回滚并重新开始执行')
  } catch (err) {
    if (err !== 'cancel') handleError(err, '回滚重试失败')
  }
}

async function handleCleanRetry() {
  if (!selectedTask.value) return
  const taskId = String(selectedTask.value.id)
  try {
    await ElMessageBox.confirm(
      '将清理工作区并回到基准 commit；历史运行与审查记录会保留。',
      '干净重试',
      { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' }
    )
    await startExecution(taskId, 'clean')
    await selectTask(selectedTask.value)
    ElMessage.success('已干净重试')
  } catch (err) {
    if (err !== 'cancel') handleError(err, '干净重试失败')
  }
}

async function handleCommit() {
  if (!selectedTask.value) return
  const taskId = String(selectedTask.value.id)
  try {
    const { value: message } = await ElMessageBox.prompt(
      '请输入 commit 消息',
      '提交变更',
      {
        confirmButtonText: '提交',
        cancelButtonText: '取消',
        inputValue: `AI task #${taskId}: ${selectedTask.value.name}`
      }
    )
    const result = await commitTask(
      taskId,
      message || `AI task #${taskId}: ${selectedTask.value.name}`
    )
    ElMessage.success(`已提交: ${result.headCommit}`)
  } catch (err) {
    if (err !== 'cancel') {
      handleError(err, '提交变更失败')
    }
  }
}

async function handleRollback() {
  if (!selectedTask.value) return
  const taskId = String(selectedTask.value.id)
  try {
    await ElMessageBox.confirm(
      '确定要回滚所有任务变更吗？这将丢弃当前任务分支上的所有未提交和已提交的修改。',
      '确认回滚',
      {
        confirmButtonText: '确定回滚',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
    const result = await rollbackTask(taskId)
    ElMessage.success(`已回滚到: ${result.headCommit}`)
  } catch (err) {
    if (err !== 'cancel') {
      handleError(err, '回滚失败')
    }
  }
}

async function handleViewRuns() {
  showRunsDialog.value = true
}

// 初始化
onMounted(() => {
  loadTasks()
  loadProjects()
})

onBeforeUnmount(() => {
  taskSelectionGuard.clear()
  if (searchTimer) clearTimeout(searchTimer)
})
</script>

<style scoped>
.task-console {
  height: 100vh;
  background-color: #f5f7fa;
}

.task-console > :deep(.el-container) {
  height: 100%;
}

.chat-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100vh;
  overflow: hidden;
  padding: 0;
}

.chat-container {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 0;
  position: relative;
}

.chat-container :deep(.chat-header) {
  flex-shrink: 0;
}

.mobile-back-bar {
  display: none;
  min-height: 44px;
  align-items: center;
  padding: 0 8px;
  background: #fff;
  border-bottom: 1px solid #e4e7ed;
}

.requirement-box {
  flex-shrink: 0;
  max-height: 112px;
  overflow-y: auto;
  padding: 12px 20px;
  background: #fafafa;
  border-bottom: 1px solid #e4e7ed;
  scrollbar-gutter: stable;
}

.requirement-label {
  font-size: 12px;
  color: #909399;
  margin-bottom: 4px;
}

.requirement-text {
  color: #303133;
  font-size: 14px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.workspace-switcher {
  display: none;
  flex-shrink: 0;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid #e4e7ed;
  background: #fff;
}

.workspace-switcher button {
  display: inline-flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 8px 12px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 13px;
}

.workspace-switcher button span {
  min-width: 22px;
  padding: 1px 6px;
  border-radius: 10px;
  background: var(--el-fill-color);
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.workspace-switcher button.active {
  border-color: var(--el-color-primary-light-7);
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-weight: 600;
}

.task-detail-workspace {
  display: grid;
  grid-template-columns: minmax(460px, 1.45fr) minmax(390px, 1fr);
  flex: 1;
  gap: 12px;
  min-height: 0;
  overflow: hidden;
  padding: 12px;
}

.conversation-panel,
.process-panel {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 2px 8px rgba(31, 45, 61, 0.05);
}

.conversation-panel {
  display: flex;
  flex-direction: column;
}

.panel-heading {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  min-height: 48px;
  padding: 8px 12px 8px 16px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  background: #fff;
}

.panel-heading strong,
.panel-heading span {
  display: block;
}

.panel-heading strong {
  color: var(--el-text-color-primary);
  font-size: 14px;
}

.panel-heading div > span {
  margin-top: 2px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.message-scroll-actions {
  display: flex;
  align-items: center;
}

.conversation-messages {
  flex: 1;
  min-height: 0;
}

.process-panel {
  background: #fafbfc;
}

.process-panel-scroll {
  height: 100%;
  overflow-y: auto;
  padding: 14px;
  scrollbar-gutter: stable;
}

.process-panel-scroll :deep(.review-panel),
.process-panel-scroll :deep(.plan-diff),
.process-panel-scroll :deep(.task-timeline),
.process-panel-scroll :deep(.token-trend),
.process-panel-scroll :deep(.agent-config-panel) {
  margin: 14px 0 0;
  background: #fff;
}

.process-panel-scroll :deep(.plan-diff-content) {
  grid-template-columns: 1fr;
}

.supporting-details {
  margin-top: 14px;
  overflow: hidden;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: #fff;
}

.supporting-details > summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 12px;
  cursor: pointer;
  list-style: none;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  font-size: 13px;
  font-weight: 600;
}

.supporting-details > summary::-webkit-details-marker {
  display: none;
}

.supporting-details > summary::after {
  content: '›';
  margin-left: 8px;
  color: var(--el-text-color-placeholder);
  font-size: 18px;
  transform: rotate(90deg);
}

.supporting-details[open] > summary::after {
  transform: rotate(-90deg);
}

.supporting-details > summary span {
  margin-left: auto;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  font-weight: 400;
}

.supporting-details :deep(.review-panel),
.supporting-details :deep(.plan-diff) {
  margin: 0;
  border: 0;
  border-top: 1px solid var(--el-border-color-lighter);
  border-radius: 0;
}

.chat-container.conversation-focus :deep(.chat-header),
.chat-container.conversation-focus > .mobile-back-bar,
.chat-container.conversation-focus > .requirement-box,
.chat-container.conversation-focus > .workspace-switcher {
  display: none;
}

.chat-container.conversation-focus .task-detail-workspace {
  grid-template-columns: minmax(0, 1fr);
  padding: 0;
}

.chat-container.conversation-focus .conversation-panel {
  display: flex;
  border: 0;
  border-radius: 0;
}

.chat-container.conversation-focus .process-panel {
  display: none !important;
}

/* 未选择任务 */
.no-task-selected {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 100%;
}

/* WebSocket 连接状态 — 右下角浮动提示，不遮挡操作按钮 */
.ws-status {
  position: fixed;
  bottom: 20px;
  right: 20px;
  z-index: 3000;
  max-width: 400px;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.15);
}

@media (max-width: 1200px) {
  .workspace-switcher {
    display: flex;
  }

  .task-detail-workspace {
    display: block;
    padding: 10px;
  }

  .task-detail-workspace .conversation-panel,
  .task-detail-workspace .process-panel {
    display: none;
    height: 100%;
  }

  .task-detail-workspace.show-conversation .conversation-panel {
    display: flex;
  }

  .task-detail-workspace.show-process .process-panel {
    display: block;
  }
}

@media (max-width: 720px) {
  .task-console :deep(.el-container) {
    width: 100%;
  }

  .task-console :deep(.task-aside) {
    width: 100% !important;
    max-width: none;
  }

  .task-console :deep(.task-aside.mobile-hidden),
  .chat-main.mobile-hidden {
    display: none;
  }

  .chat-main {
    width: 100%;
  }

  .mobile-back-bar {
    display: flex;
  }

  .chat-container {
    width: 100%;
  }

  .requirement-box {
    max-height: 88px;
    padding: 8px 12px;
  }

  .task-detail-workspace {
    padding: 6px;
  }

  .conversation-panel,
  .process-panel {
    border-radius: 7px;
  }

  .process-panel-scroll {
    padding: 10px;
  }

  .ws-status {
    right: 8px;
    bottom: 8px;
    left: 8px;
    max-width: none;
  }
}
</style>
