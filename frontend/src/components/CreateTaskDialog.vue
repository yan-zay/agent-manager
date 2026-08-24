<template>
  <el-dialog v-model="visible" title="新建任务" width="600px">
    <el-form :model="form" label-width="100px">
      <el-form-item label="任务模板">
        <el-select
          v-model="form.templateId"
          placeholder="可选；模板不会继承无人值守授权或验证豁免"
          clearable
          style="width: 100%"
          @change="applyTemplate"
        >
          <el-option
            v-for="template in taskTemplates"
            :key="template.id"
            :label="`${template.name} · v${template.version}`"
            :value="template.id"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="任务名称" required>
        <el-input v-model="form.name" placeholder="输入任务名称" />
      </el-form-item>
      <el-form-item label="需求" required>
        <el-input
          v-model="form.requirement"
          type="textarea"
          placeholder="描述你的需求..."
          :rows="4"
        />
      </el-form-item>

      <el-divider content-position="left">工作区</el-divider>
      <el-form-item label="选择项目">
        <el-select
          v-model="form.projectPath"
          placeholder="选择项目"
          style="width: 100%"
          filterable
          remote
          :remote-method="searchProjects"
          :loading="loadingProjects"
          @change="handleProjectChange"
        >
          <el-option
            v-for="project in filteredProjects"
            :key="project.path"
            :label="project.name"
            :value="project.path"
          >
            <div class="project-option">
              <span class="project-name">{{ project.name }}</span>
              <el-tag v-if="project.isGitRepo" type="success" size="small"
                >Git</el-tag
              >
              <span v-if="project.currentBranch" class="project-branch">{{
                project.currentBranch
              }}</span>
            </div>
          </el-option>
        </el-select>
      </el-form-item>

      <el-form-item v-if="isGitRepo" label="分支">
        <el-select
          v-model="form.branch"
          placeholder="选择分支"
          style="width: 100%"
          filterable
          allow-create
        >
          <el-option-group v-if="branches.current" label="当前分支">
            <el-option :label="branches.current" :value="branches.current">
              <span>{{ branches.current }}</span>
              <el-tag type="success" size="small" style="margin-left: 8px"
                >当前</el-tag
              >
            </el-option>
          </el-option-group>
          <el-option-group v-if="branches.local.length > 0" label="本地分支">
            <el-option
              v-for="b in branches.local"
              :key="b"
              :label="b"
              :value="b"
            />
          </el-option-group>
        </el-select>
      </el-form-item>
      <el-form-item v-if="isGitRepo" label="隔离模式">
        <el-radio-group v-model="form.workspaceMode">
          <el-radio value="strict_branch">严格分支（默认）</el-radio>
          <el-radio value="worktree"
            >可选 worktree（同项目并行/保留现场）</el-radio
          >
        </el-radio-group>
      </el-form-item>
      <el-alert
        v-if="form.workspaceMode === 'worktree'"
        class="worktree-alert"
        type="warning"
        :closable="false"
        show-icon
        title="worktree 会创建独立目录并占用额外磁盘；超预算时拒绝新建，不清理旧现场"
      />

      <el-divider content-position="left">复合任务依赖</el-divider>
      <el-form-item label="上游任务">
        <TaskDependencySelector
          v-model="form.dependencyTaskIds"
          :candidates="dependencyCandidates"
        />
      </el-form-item>

      <el-divider content-position="left">任务级证据门禁</el-divider>
      <el-form-item label="允许路径">
        <el-input
          v-model="form.allowedPathsText"
          type="textarea"
          :rows="2"
          placeholder="可选，每行一个仓库相对 glob，例如 src/**；为空表示允许所有仓库内路径"
        />
      </el-form-item>
      <el-form-item label="禁止路径">
        <el-input
          v-model="form.deniedPathsText"
          type="textarea"
          :rows="2"
          placeholder="每行一个仓库相对 glob，例如 secrets/**；deny 始终优先"
        />
      </el-form-item>
      <el-form-item label="预计范围">
        <div class="risk-scale-inputs">
          <el-input-number
            v-model="form.expectedChangedFiles"
            :min="0"
            :max="1000000"
          />
          <span>个文件</span>
          <el-input-number
            v-model="form.expectedChangedKiB"
            :min="0"
            :max="10737418240"
          />
          <span>KiB</span>
        </div>
      </el-form-item>
      <el-form-item label="验证豁免">
        <el-checkbox v-model="form.verificationWaiverEnabled">
          本任务没有可运行的验证命令，申请显式 waiver
        </el-checkbox>
      </el-form-item>
      <template v-if="form.verificationWaiverEnabled">
        <el-alert
          class="verification-waiver-alert"
          type="warning"
          :closable="false"
          show-icon
          title="验证豁免只覆盖“没有命令”，不会覆盖已配置或自动检测到的失败命令"
        />
        <el-form-item label="豁免理由" required>
          <el-input
            v-model="form.verificationWaiverReason"
            type="textarea"
            :rows="2"
            maxlength="1000"
            show-word-limit
            placeholder="至少 10 个字符，说明为什么无法自动验证以及人工验收方式"
          />
        </el-form-item>
        <el-form-item label="到期时间" required>
          <el-date-picker
            v-model="form.verificationWaiverExpiresAt"
            type="datetime"
            value-format="YYYY-MM-DDTHH:mm:ss.SSSZ"
            placeholder="最长 30 天，过期自动阻断"
            style="width: 100%"
          />
        </el-form-item>
      </template>

      <el-divider content-position="left">选项</el-divider>
      <el-form-item label="无人值守">
        <div class="unattended-option">
          <el-switch
            v-model="form.autoExecute"
            :disabled="!isGitRepo"
            :title="
              isGitRepo
                ? '跳过方案人工批准并持续运行到待验收、失败或取消'
                : '无人值守执行需要先选择 Git 项目'
            "
          />
          <span>无需人工批准直接执行方案</span>
        </div>
      </el-form-item>
      <el-alert
        v-if="form.autoExecute"
        class="unattended-risk-alert"
        title="高风险：任务将跳过方案人工批准"
        type="error"
        :closable="false"
        show-icon
        description="即使方案达到最大迭代次数仍未收敛，系统也会使用最新候选方案继续修改所选 Git 仓库，并自动完成审查和修复，直到待人工验收、失败或取消。"
      />
      <el-alert
        v-if="form.autoExecute && riskAssessment"
        class="risk-policy-alert"
        :type="riskAssessment.directExecutionAllowed ? 'success' : 'error'"
        :closable="false"
        show-icon
        :title="`风险策略 v${riskAssessment.policyVersion}：${riskAssessment.riskLevel}`"
        :description="riskAssessment.reasons.join('；')"
      />
      <section
        v-if="form.autoExecute"
        class="unattended-risk-summary"
        aria-label="无人值守执行授权摘要"
      >
        <h4>本次授权边界</h4>
        <p>
          <strong>目标仓库：</strong>{{ selectedProject?.path || '未选择' }}
        </p>
        <p><strong>基础分支：</strong>{{ form.branch || '未选择' }}</p>
        <p>
          <strong>写权限：</strong>仅任务分支中的 workspace-write，仍受
          allow/deny 路径门禁约束
        </p>
        <p v-if="resourceSettingsLoading">正在读取控制面硬预算…</p>
        <el-alert
          v-else-if="resourceSettingsError"
          type="error"
          :closable="false"
          show-icon
          title="无法读取任务硬预算，禁止启用无人值守授权"
          :description="resourceSettingsError"
        />
        <template v-else-if="resourceSettings">
          <p>
            <strong>任务硬预算：</strong>
            {{ formatInteger(resourceSettings.taskBudgetDefaults.tokens) }}
            Token；预估费用 US${{
              formatUsd(resourceSettings.taskBudgetDefaults.estimatedCostUsd)
            }}；最长
            {{
              formatDuration(resourceSettings.taskBudgetDefaults.wallClockMs)
            }}
          </p>
          <p>
            <strong>数据/进程预算：</strong>artifact
            {{
              formatBytes(resourceSettings.taskBudgetDefaults.artifactBytes)
            }}；输出
            {{
              formatBytes(resourceSettings.taskBudgetDefaults.outputBytes)
            }}；进程 RSS
            {{
              formatBytes(resourceSettings.taskBudgetDefaults.processRssBytes)
            }}
          </p>
        </template>
        <p class="git-no-go">
          系统不会自动 commit、push、merge、rollback、删除未知文件或标记
          completed；最终验收始终由人工完成。
        </p>
      </section>
      <el-form-item v-if="form.autoExecute" label="风险确认" required>
        <el-checkbox
          v-model="riskConfirmation"
          class="unattended-risk-confirmation"
          :disabled="!resourceSettings || !isRiskAssessmentCurrent"
        >
          我已理解上述风险，并授权本任务跳过方案人工批准
        </el-checkbox>
      </el-form-item>
      <el-form-item label="Ultracode">
        <el-checkbox v-model="form.ultracode">开启深度推理模式</el-checkbox>
      </el-form-item>
      <el-form-item label="Workflow">
        <el-checkbox v-model="form.workflow">开启多步骤自动化</el-checkbox>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="loading" @click="handleCreate"
        >创建</el-button
      >
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useTaskApi } from '../composables/useTaskApi.js'
import { useApi } from '../composables/useApi.js'
import TaskDependencySelector from './TaskDependencySelector.vue'
import type {
  CreateTaskRequest,
  RiskAssessmentRequest,
  RiskPolicyDecision,
  TaskDependencyCandidate,
  TaskTemplateRecord
} from '../types/task.js'

const { getBranches, listTaskTemplates, assessTaskRisk } = useTaskApi()
const { getResourceSettings } = useApi()

interface ResourceSettingsSnapshot {
  taskBudgetDefaults: {
    tokens: number
    estimatedCostUsd: number
    wallClockMs: number
    artifactBytes: number
    outputBytes: number
    processRssBytes: number
  }
}

interface Props {
  modelValue: boolean
  loading?: boolean
  projects: Array<{
    name: string
    path: string
    isGitRepo: boolean
    currentBranch?: string
  }>
  loadingProjects?: boolean
  dependencyCandidates?: TaskDependencyCandidate[]
}

const props = withDefaults(defineProps<Props>(), {
  dependencyCandidates: () => []
})

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  create: [data: CreateTaskRequest]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value)
})

const form = ref({
  name: '',
  requirement: '',
  autoExecute: false,
  ultracode: false,
  workflow: false,
  projectPath: '',
  branch: 'main',
  allowedPathsText: '',
  deniedPathsText: '',
  verificationWaiverEnabled: false,
  verificationWaiverReason: '',
  verificationWaiverExpiresAt: defaultWaiverExpiry(),
  templateId: '',
  expectedChangedFiles: 10,
  expectedChangedKiB: 256,
  workspaceMode: 'strict_branch' as 'strict_branch' | 'worktree',
  dependencyTaskIds: [] as string[]
})
const taskTemplates = ref<TaskTemplateRecord[]>([])
const riskAssessment = ref<RiskPolicyDecision | null>(null)
const assessedCanonicalInput = ref('')
const confirmedClientInputSha256 = ref('')
let riskAssessmentRequestVersion = 0
let riskAssessmentTimer: ReturnType<typeof setTimeout> | undefined
const formStartedAt = ref(new Date().toISOString())
const autoExecuteRiskConfirmed = ref(false)
const resourceSettings = ref<ResourceSettingsSnapshot | null>(null)
const resourceSettingsLoading = ref(false)
const resourceSettingsError = ref('')

const filteredProjects = ref(props.projects)
const branches = ref<{ current: string; local: string[]; remote: string[] }>({
  current: '',
  local: [],
  remote: []
})

const isGitRepo = computed(() => {
  if (!form.value.projectPath) return false
  const project = props.projects.find((p) => p.path === form.value.projectPath)
  return project?.isGitRepo || false
})

watch(
  () => props.projects,
  (newProjects) => {
    filteredProjects.value = newProjects
  }
)

watch(isGitRepo, (enabled) => {
  if (!enabled) {
    form.value.autoExecute = false
    autoExecuteRiskConfirmed.value = false
  }
})
const selectedProject = computed(() =>
  props.projects.find((project) => project.path === form.value.projectPath)
)

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

function currentRiskAssessmentRequest(): RiskAssessmentRequest {
  return {
    projectPath: form.value.projectPath,
    pathPolicy: {
      allow: parsePatterns(form.value.allowedPathsText),
      deny: parsePatterns(form.value.deniedPathsText)
    },
    riskContext: {
      expectedPaths: parsePatterns(form.value.allowedPathsText),
      expectedChangedFiles: form.value.expectedChangedFiles,
      expectedChangedBytes: form.value.expectedChangedKiB * 1024
    },
    hasVerificationWaiver: form.value.verificationWaiverEnabled,
    requestedDirectExecution: true
  }
}

const currentRiskCanonicalInput = computed(() =>
  canonicalJson({
    assessment: currentRiskAssessmentRequest(),
    verificationWaiver: form.value.verificationWaiverEnabled
      ? {
          reason: form.value.verificationWaiverReason.trim(),
          expiresAt: form.value.verificationWaiverExpiresAt
        }
      : null
  })
)

const isRiskAssessmentCurrent = computed(
  () =>
    form.value.autoExecute &&
    Boolean(riskAssessment.value?.inputSha256) &&
    assessedCanonicalInput.value === currentRiskCanonicalInput.value
)

const riskConfirmation = computed({
  get: () =>
    autoExecuteRiskConfirmed.value &&
    isRiskAssessmentCurrent.value &&
    confirmedClientInputSha256.value === riskAssessment.value?.inputSha256,
  set: (confirmed: boolean) => {
    autoExecuteRiskConfirmed.value = confirmed && isRiskAssessmentCurrent.value
    confirmedClientInputSha256.value =
      confirmed && isRiskAssessmentCurrent.value
        ? riskAssessment.value?.inputSha256 || ''
        : ''
  }
})

function invalidateRiskAssessment(scheduleRefresh = true): void {
  riskAssessmentRequestVersion += 1
  if (riskAssessmentTimer) clearTimeout(riskAssessmentTimer)
  riskAssessmentTimer = undefined
  riskAssessment.value = null
  assessedCanonicalInput.value = ''
  autoExecuteRiskConfirmed.value = false
  confirmedClientInputSha256.value = ''
  if (scheduleRefresh && form.value.autoExecute && form.value.projectPath) {
    riskAssessmentTimer = setTimeout(() => {
      riskAssessmentTimer = undefined
      void loadRiskAssessment()
    }, 200)
  }
}

watch(
  () => form.value.autoExecute,
  (enabled) => {
    invalidateRiskAssessment(false)
    if (enabled) {
      void loadResourceSettings()
      void loadRiskAssessment()
    }
  }
)

watch(currentRiskCanonicalInput, (next, previous) => {
  if (next !== previous) invalidateRiskAssessment()
})

onMounted(async () => {
  try {
    taskTemplates.value = await listTaskTemplates()
  } catch {
    taskTemplates.value = []
  }
})

onBeforeUnmount(() => {
  riskAssessmentRequestVersion += 1
  if (riskAssessmentTimer) clearTimeout(riskAssessmentTimer)
})

function parsePatterns(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/\r?\n/)
        .map((pattern) => pattern.trim())
        .filter(Boolean)
    )
  ]
}

async function loadRiskAssessment() {
  if (!form.value.autoExecute || !form.value.projectPath) return
  const requestVersion = ++riskAssessmentRequestVersion
  const canonicalInput = currentRiskCanonicalInput.value
  const request = currentRiskAssessmentRequest()
  try {
    const decision = await assessTaskRisk(request)
    if (
      requestVersion !== riskAssessmentRequestVersion ||
      canonicalInput !== currentRiskCanonicalInput.value ||
      !form.value.autoExecute
    ) {
      return
    }
    riskAssessment.value = decision
    assessedCanonicalInput.value = canonicalInput
  } catch (error) {
    if (
      requestVersion !== riskAssessmentRequestVersion ||
      canonicalInput !== currentRiskCanonicalInput.value ||
      !form.value.autoExecute
    ) {
      return
    }
    riskAssessment.value = {
      policyVersion: 0,
      policySha256: '',
      inputSha256: '',
      riskLevel: 'high',
      requestedDirectExecution: true,
      directExecutionAllowed: false,
      reasons: [error instanceof Error ? error.message : '风险策略评估失败']
    }
    assessedCanonicalInput.value = canonicalInput
  }
}

function applyTemplate(templateId: string) {
  const selected = taskTemplates.value.find(
    (template) => template.id === templateId
  )
  if (!selected) return
  const template = selected.template
  form.value.name = template.name || form.value.name
  form.value.requirement = template.requirement
  form.value.projectPath = template.projectPath || form.value.projectPath
  form.value.branch = template.branch || form.value.branch
  form.value.allowedPathsText = (template.pathPolicy?.allow || []).join('\n')
  form.value.deniedPathsText = (template.pathPolicy?.deny || []).join('\n')
  form.value.expectedChangedFiles =
    template.riskContext?.expectedChangedFiles || 10
  form.value.expectedChangedKiB = Math.ceil(
    (template.riskContext?.expectedChangedBytes || 256 * 1024) / 1024
  )
  form.value.ultracode = template.ultracode === true
  form.value.workflow = template.workflow === true
  form.value.workspaceMode = template.workspaceMode || 'strict_branch'
  // These fields are authorization, never template data.
  form.value.autoExecute = false
  form.value.verificationWaiverEnabled = false
  form.value.dependencyTaskIds = []
  autoExecuteRiskConfirmed.value = false
}

async function loadResourceSettings() {
  resourceSettingsLoading.value = true
  resourceSettingsError.value = ''
  resourceSettings.value = null
  try {
    const response = await getResourceSettings()
    if (!response.success || !response.data) {
      throw new Error(response.error || '控制面没有返回预算快照')
    }
    resourceSettings.value = response.data as ResourceSettingsSnapshot
  } catch (error) {
    resourceSettingsError.value =
      error instanceof Error ? error.message : '读取预算失败'
  } finally {
    resourceSettingsLoading.value = false
  }
}

function formatInteger(value: number) {
  return new Intl.NumberFormat('zh-CN').format(value)
}

function formatUsd(value: number) {
  return Number(value).toFixed(2)
}

function formatDuration(value: number) {
  const minutes = Math.ceil(value / 60_000)
  return `${minutes} 分钟`
}

function formatBytes(value: number) {
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GiB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MiB`
  return `${Math.ceil(value / 1024)} KiB`
}

function searchProjects(query: string) {
  if (query) {
    filteredProjects.value = props.projects.filter(
      (project) =>
        project.name.toLowerCase().includes(query.toLowerCase()) ||
        project.path.toLowerCase().includes(query.toLowerCase())
    )
  } else {
    filteredProjects.value = props.projects
  }
}

async function handleProjectChange(projectPath: string) {
  const project = props.projects.find((p) => p.path === projectPath)
  if (project?.isGitRepo) {
    await loadBranches(projectPath)
  } else {
    branches.value = { current: '', local: [], remote: [] }
  }
}

async function loadBranches(projectPath: string) {
  try {
    branches.value = await getBranches(projectPath)
    if (branches.value.current) {
      form.value.branch = branches.value.current
    }
  } catch (err) {
    console.error('Failed to load branches:', err)
    ElMessage.error('加载分支列表失败，请检查网络连接')
  }
}

function handleCreate() {
  if (!form.value.name || !form.value.requirement) {
    ElMessage.warning('请填写任务名称和需求')
    return
  }
  if (form.value.autoExecute && !autoExecuteRiskConfirmed.value) {
    ElMessage.warning('请先确认无人值守执行的高风险提示')
    return
  }
  if (form.value.autoExecute && !isRiskAssessmentCurrent.value) {
    ElMessage.warning('风险输入已变化，请等待当前风险策略重新评估并再次确认')
    return
  }
  if (form.value.autoExecute && !resourceSettings.value) {
    ElMessage.warning('尚未取得控制面任务硬预算，不能创建无人值守任务')
    return
  }
  if (form.value.autoExecute && !riskAssessment.value?.directExecutionAllowed) {
    ElMessage.warning('当前风险策略要求人工批准，不能创建无人值守任务')
    return
  }
  if (
    form.value.verificationWaiverEnabled &&
    form.value.verificationWaiverReason.trim().length < 10
  ) {
    ElMessage.warning('请填写至少 10 个字符的验证豁免理由')
    return
  }
  if (
    form.value.verificationWaiverEnabled &&
    (!form.value.verificationWaiverExpiresAt ||
      new Date(form.value.verificationWaiverExpiresAt).getTime() <= Date.now())
  ) {
    ElMessage.warning('验证豁免必须设置未来的到期时间')
    return
  }
  const project = props.projects.find((p) => p.path === form.value.projectPath)
  emit('create', {
    name: form.value.name,
    requirement: form.value.requirement,
    autoExecute: form.value.autoExecute,
    directExecutionRiskAccepted: form.value.autoExecute
      ? autoExecuteRiskConfirmed.value
      : undefined,
    ultracode: form.value.ultracode,
    workflow: form.value.workflow,
    projectName: project?.name || undefined,
    projectPath: form.value.projectPath || undefined,
    branch: form.value.branch || undefined,
    pathPolicy: {
      allow: parsePatterns(form.value.allowedPathsText),
      deny: parsePatterns(form.value.deniedPathsText)
    },
    verificationWaiver: form.value.verificationWaiverEnabled
      ? {
          reason: form.value.verificationWaiverReason.trim(),
          expiresAt: new Date(
            form.value.verificationWaiverExpiresAt
          ).toISOString()
        }
      : undefined,
    riskContext: {
      expectedPaths: parsePatterns(form.value.allowedPathsText),
      expectedChangedFiles: form.value.expectedChangedFiles,
      expectedChangedBytes: form.value.expectedChangedKiB * 1024
    },
    templateId: form.value.templateId || undefined,
    formStartedAt: formStartedAt.value,
    workspaceMode: form.value.workspaceMode,
    dependencyTaskIds: [...form.value.dependencyTaskIds]
  })
  // 重置表单
  form.value = {
    name: '',
    requirement: '',
    autoExecute: false,
    ultracode: false,
    workflow: false,
    projectPath: '',
    branch: 'main',
    allowedPathsText: '',
    deniedPathsText: '',
    verificationWaiverEnabled: false,
    verificationWaiverReason: '',
    verificationWaiverExpiresAt: defaultWaiverExpiry(),
    templateId: '',
    expectedChangedFiles: 10,
    expectedChangedKiB: 256,
    workspaceMode: 'strict_branch' as 'strict_branch' | 'worktree',
    dependencyTaskIds: [] as string[]
  }
  formStartedAt.value = new Date().toISOString()
  autoExecuteRiskConfirmed.value = false
  confirmedClientInputSha256.value = ''
  assessedCanonicalInput.value = ''
  riskAssessment.value = null
  resourceSettings.value = null
  resourceSettingsError.value = ''
}

function defaultWaiverExpiry() {
  return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
}
</script>

<style scoped>
.project-option {
  display: flex;
  align-items: center;
  gap: 8px;
}

.project-name {
  flex: 1;
}

.project-branch {
  font-size: 12px;
  color: #909399;
}

.unattended-option {
  display: flex;
  align-items: center;
  gap: 10px;
}

.unattended-risk-alert {
  margin: -4px 0 18px;
}

.unattended-risk-summary {
  margin: -8px 0 18px;
  padding: 12px 14px;
  border: 1px solid #f3b2b2;
  border-radius: 6px;
  background: #fff7f7;
  color: #5f2323;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.unattended-risk-summary h4,
.unattended-risk-summary p {
  margin: 0 0 8px;
}

.unattended-risk-summary p:last-child {
  margin-bottom: 0;
}

.git-no-go {
  font-weight: 600;
}

.verification-waiver-alert {
  margin: -4px 0 18px;
}

.worktree-alert {
  margin: -5px 0 18px;
}

.risk-policy-alert {
  margin: -10px 0 18px;
}

.risk-scale-inputs {
  display: flex;
  align-items: center;
  gap: 7px;
}

.unattended-risk-confirmation {
  height: auto;
  white-space: normal;
}
</style>
