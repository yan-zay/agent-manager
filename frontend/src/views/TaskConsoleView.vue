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
        <div v-if="selectedTask" class="chat-container">
          <div class="mobile-back-bar">
            <el-button text :icon="ArrowLeft" @click="closeMobileDetail">返回任务列表</el-button>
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
          />

          <!-- 需求描述 -->
          <div class="requirement-box">
            <div class="requirement-label">需求</div>
            <div class="requirement-text">{{ selectedTask.requirement }}</div>
          </div>

          <!-- 方案版本对比 -->
          <PlanDiff
            v-if="selectedTask.planVersions && selectedTask.planVersions.length > 1"
            :plan-versions="selectedTask.planVersions"
            :final-plan="selectedTask.finalPlan"
          />

          <!-- 聊天消息区域 -->
          <MessageList
            ref="messageListRef"
            :messages="selectedTask.messages"
            :generating="generating"
            :expanded-messages="expandedMessages"
            @toggle-expand="toggleExpand"
          />

          <!-- 代码审查面板 -->
          <ReviewPanel
            v-if="selectedTask.codeReviews && selectedTask.codeReviews.length > 0"
            :code-reviews="selectedTask.codeReviews"
            :task-id="String(selectedTask.id)"
            :task-status="selectedTask.status"
          />

          <!-- 任务时间线 -->
          <TaskTimeline
            v-if="selectedTask.messages && selectedTask.messages.length > 0"
            :messages="selectedTask.messages"
          />

          <!-- Token 消耗趋势 -->
          <TokenCostTrend
            v-if="selectedTask.tokenUsage && selectedTask.tokenUsage.length > 0"
            :token-usage="selectedTask.tokenUsage"
          />

          <!-- 任务级 Agent 配置 -->
          <AgentConfigPanel
            v-if="selectedTask.agentConfig && selectedTask.agentConfig.length > 0"
            :task-id="String(selectedTask.id)"
            :agent-config="selectedTask.agentConfig"
          />

          <!-- 聊天输入 -->
          <ChatInput :sending="sendingMessage" @send="sendChatMessage" />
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
          <el-button type="primary" size="small" @click="wsReconnect" style="margin-left: 12px">
            重新连接
          </el-button>
        </template>
      </el-alert>
    </div>

    <!-- 跳转按钮 -->
    <div v-if="selectedTask" class="scroll-buttons">
      <el-button circle size="small" @click="scrollToTop" :icon="Top" />
      <el-button circle size="small" @click="scrollToBottom" :icon="Bottom" />
    </div>

    <!-- 创建任务对话框 -->
    <CreateTaskDialog
      v-model="showCreateDialog"
      :loading="loading"
      :projects="projects"
      :loading-projects="loadingProjects"
      @create="handleCreateTask"
    />

    <!-- 人工确认对话框 -->
    <ApproveDialog v-model="showApproveDialog" :loading="loading" @approve="handleApprove" />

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
import { Top, Bottom, ArrowLeft } from '@element-plus/icons-vue'
import { useTaskApi, ApiError } from '../composables/useTaskApi.js'
import { useTaskWebSocket } from '../composables/useTaskWebSocket.js'
import { getAgentLabel } from '../utils/status.js'
import { formatNumber } from '../utils/format.js'
import TaskList from '../components/TaskList.vue'
import TaskHeader from '../components/TaskHeader.vue'
import MessageList from '../components/MessageList.vue'
import ChatInput from '../components/ChatInput.vue'
import CreateTaskDialog from '../components/CreateTaskDialog.vue'
import ApproveDialog from '../components/ApproveDialog.vue'
import ReviewPanel from '../components/ReviewPanel.vue'
import TaskTimeline from '../components/TaskTimeline.vue'
import PlanDiff from '../components/PlanDiff.vue'
import TokenCostTrend from '../components/TokenCostTrend.vue'
import AgentConfigPanel from '../components/AgentConfigPanel.vue'
import RunDetailDialog from '../components/RunDetailDialog.vue'
import type { TaskStatus, TaskSession, CreateTaskRequest } from '../types/task.js'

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
} = useTaskApi()
const {
  connected: wsConnected,
  error: wsError,
  reconnect: wsReconnect,
  subscribeTask,
  unsubscribeTask,
} = useTaskWebSocket()

// 状态
const tasks = ref<TaskSession[]>([])
const selectedTask = ref<TaskSession | null>(null)
const generating = ref(false)
const loadingTasks = ref(false)
const searchQuery = ref('')
const currentPage = ref(1)
const totalTasks = ref(0)
const totalPages = ref(0)
const hasMoreTasks = computed(() => currentPage.value < totalPages.value)
let taskListRequestSequence = 0
let searchTimer: ReturnType<typeof setTimeout> | undefined
const expandedMessages = ref<Record<string, boolean>>({})
const stopping = ref(false)
const messageListRef = ref<InstanceType<typeof MessageList> | null>(null)
const sendingMessage = ref(false)

// 项目相关
const projects = ref<
  Array<{ name: string; path: string; isGitRepo: boolean; currentBranch?: string }>
>([])
const loadingProjects = ref(false)

// 对话框状态
const showCreateDialog = ref(false)
const showApproveDialog = ref(false)
const showRunsDialog = ref(false)

// 计算属性
const totalTokens = computed(() => {
  if (!selectedTask.value?.tokenUsage) return 0
  return selectedTask.value.tokenUsage.reduce((sum, u) => sum + u.totalTokens, 0)
})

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
watch(wsError, newError => {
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
  const index = tasks.value.findIndex(item => String(item.id) === String(task.id))
  if (index < 0) return
  tasks.value[index] = {
    ...tasks.value[index],
    status: task.status,
    isExecuting: task.isExecuting,
    currentAgent: task.currentAgent,
    currentIteration: task.currentIteration,
    finalPlan: task.finalPlan,
    updatedAt: task.updatedAt,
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
  unsubscribeTask()
  selectedTask.value = null
  generating.value = false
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
      ...(searchQuery.value ? { search: searchQuery.value } : {}),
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
  try {
    unsubscribeTask()
    selectedTask.value = await getTask(String(task.id))
    generating.value = selectedTask.value.isExecuting

    subscribeTask(
      String(task.id),
      updatedTask => {
        selectedTask.value = updatedTask
        generating.value = updatedTask.isExecuting
        syncTaskSummary(updatedTask)
        nextTick(() => scrollToBottom())
      },
      newMessage => {
        if (selectedTask.value) {
          selectedTask.value.messages.push(newMessage)
          nextTick(() => scrollToBottom())
        }
      },
      newStatus => {
        if (selectedTask.value) {
          selectedTask.value.status = newStatus as TaskStatus
          generating.value = newStatus === 'planning' || newStatus === 'executing'
          syncTaskSummary(selectedTask.value)
        }
      }
    )
  } catch (err) {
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
    await approvePlan(String(selectedTask.value.id), data.approved, data.feedback)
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
        inputValidator: value => (value.trim() ? true : '修改要求不能为空'),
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
    await ElMessageBox.confirm('确定要删除这个任务吗？此操作不可恢复。', '确认删除', {
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      type: 'warning',
    })
    await deleteTask(String(selectedTask.value.id))
    selectedTask.value = null
    await loadTasks()
    ElMessage.success('任务已删除')
  } catch (err) {
    if (err !== 'cancel') {
      handleError(err, '删除任务失败')
    }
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
    const { value: message } = await ElMessageBox.prompt('请输入 commit 消息', '提交变更', {
      confirmButtonText: '提交',
      cancelButtonText: '取消',
      inputValue: `AI task #${taskId}: ${selectedTask.value.name}`,
    })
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
        type: 'warning',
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
  if (searchTimer) clearTimeout(searchTimer)
})
</script>

<style scoped>
.task-console {
  height: 100vh;
  background-color: #f5f7fa;
}

.chat-main {
  display: flex;
  flex-direction: column;
  padding: 0;
}

.chat-container {
  display: flex;
  flex-direction: column;
  height: 100vh;
  position: relative;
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
  padding: 12px 20px;
  background: #fafafa;
  border-bottom: 1px solid #e4e7ed;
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
}

/* Token 消耗面板 */
.token-panel {
  background: #fff;
  border-top: 1px solid #e4e7ed;
  padding: 12px 16px;
}

.token-panel-header {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
  margin-bottom: 8px;
}

.token-panel-content {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.token-item {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 12px;
  color: #606266;
}

.token-agent {
  font-weight: 500;
  min-width: 90px;
}

.token-count {
  font-family: monospace;
  color: #303133;
}

.token-total {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  font-weight: 600;
  color: #303133;
  padding-top: 6px;
  border-top: 1px solid #ebeef5;
}

/* 未选择任务 */
.no-task-selected {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 100%;
}

/* 跳转按钮 */
.scroll-buttons {
  position: fixed;
  right: 24px;
  bottom: 120px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 2000;
}

.scroll-buttons .el-button {
  margin-left: 0 !important;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.1);
  background: #fff;
  border: 1px solid #e4e7ed;
  color: #606266;
}

.scroll-buttons .el-button:hover {
  background: #ecf5ff;
  border-color: #409eff;
  color: #409eff;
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

  .ws-status {
    right: 8px;
    bottom: 8px;
    left: 8px;
    max-width: none;
  }

  .scroll-buttons {
    display: none;
  }
}
</style>
