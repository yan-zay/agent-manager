<template>
  <el-card class="deployment-capability-panel" shadow="never">
    <template #header>
      <div class="panel-heading">
        <div>
          <strong>部署能力边界</strong>
          <small>只读展示当前版本经过验证的部署范围</small>
        </div>
        <el-tag :type="report ? 'success' : 'info'" size="small">
          {{ report ? '本地单实例' : '只读报告' }}
        </el-tag>
      </div>
    </template>

    <el-alert
      v-if="report"
      type="warning"
      :closable="false"
      show-icon
      title="当前版本仅支持本地单实例运行"
      description="团队单实例和多实例保持 fail-closed；此面板不会启用、切换或放宽部署模式。"
    />

    <el-skeleton v-if="loading" :rows="4" animated class="panel-state" />
    <el-alert
      v-else-if="error"
      type="error"
      :closable="false"
      show-icon
      title="部署能力报告加载失败"
      :description="error"
      class="panel-state"
    />

    <template v-else-if="report">
      <el-descriptions
        class="safety-envelope"
        :column="isMobile ? 1 : 3"
        border
        size="small"
      >
        <el-descriptions-item label="网络边界">仅回环地址</el-descriptions-item>
        <el-descriptions-item label="Manager 实例"
          >严格单实例</el-descriptions-item
        >
        <el-descriptions-item label="操作身份"
          >单一本地系统身份</el-descriptions-item
        >
      </el-descriptions>

      <div class="mode-grid" aria-label="部署模式能力">
        <article
          v-for="capability in report.capabilities"
          :key="capability.mode"
          class="mode-card"
          :class="`mode-card--${capability.status}`"
        >
          <header>
            <strong>{{ modeLabel(capability.mode) }}</strong>
            <el-tag
              :type="capability.status === 'supported' ? 'success' : 'danger'"
              size="small"
            >
              {{ capability.status === 'supported' ? '已支持' : '已阻断' }}
            </el-tag>
          </header>

          <p v-if="capability.status === 'supported'" class="supported-note">
            仅在上述安全边界内受支持；不会隐式扩展为远程或团队部署。
          </p>
          <ul v-else class="blocker-list">
            <li v-for="code in capability.blockerCodes" :key="code">
              <code>{{ code }}</code>
              <span>{{ blockerExplanation(code) }}</span>
            </li>
          </ul>
        </article>
      </div>

      <p class="read-only-note">
        报告 schema v{{
          report.schemaVersion
        }}；这是能力声明，不是启用入口。所有非本地部署能力仍需完成安全门禁并重新发布版本。
      </p>
    </template>
  </el-card>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useApi } from '../composables/useApi.js'
import type {
  DeploymentCapabilityReport,
  DeploymentMode
} from '../types/deployment.js'

const BLOCKER_EXPLANATIONS: Readonly<Record<string, string>> = Object.freeze({
  AUTHENTICATED_IDENTITY_NOT_IMPLEMENTED: '尚未实现可认证的用户身份。',
  RBAC_NOT_IMPLEMENTED: '尚未实现基于角色的访问控制。',
  MANAGED_SECRETS_NOT_IMPLEMENTED: '尚未实现托管密钥与凭据隔离。',
  REMOTE_NETWORK_BOUNDARY_NOT_VALIDATED: '远程网络访问边界尚未完成验证。',
  DISTRIBUTED_LEASE_NOT_VALIDATED: '分布式租约与接管语义尚未完成验证。',
  TEAM_AUDIT_ASSURANCE_NOT_VALIDATED: '团队操作的审计保证尚未完成验证。',
  PRODUCTION_RECOVERY_NOT_VALIDATED: '生产级恢复目标尚未取得持续证据。',
  WORKER_IDENTITY_NOT_IMPLEMENTED: '尚未实现可认证的 Worker 身份。',
  END_TO_END_WRITER_FENCING_NOT_VALIDATED: '端到端写入 fencing 尚未完成验证。',
  CROSS_INSTANCE_SCHEDULING_NOT_IMPLEMENTED: '尚未实现跨实例调度。',
  CROSS_INSTANCE_EVENT_DELIVERY_NOT_IMPLEMENTED: '尚未实现跨实例事件投递。',
  REMOTE_WORKSPACE_ISOLATION_NOT_IMPLEMENTED: '尚未实现远程工作区隔离。',
  NETWORK_PARTITION_CHAOS_NOT_VALIDATED: '网络分区混沌场景尚未完成验证。'
})

const MODE_LABELS: Record<DeploymentMode, string> = {
  local_single_instance: '本地单实例',
  team_single_instance: '团队单实例',
  multi_instance: '多实例'
}

const api = useApi()
const loading = ref(true)
const error = ref<string | null>(null)
const report = ref<DeploymentCapabilityReport | null>(null)
const isMobile = ref(window.innerWidth <= 720)

function modeLabel(mode: DeploymentMode): string {
  return MODE_LABELS[mode]
}

function blockerExplanation(code: string): string {
  return BLOCKER_EXPLANATIONS[code] || '未识别的阻断项；按阻断处理。'
}

function isCompatibleReport(
  value: unknown
): value is DeploymentCapabilityReport {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<DeploymentCapabilityReport>
  if (!(
    candidate.schemaVersion === 1 &&
    candidate.currentMode === 'local_single_instance' &&
    Array.isArray(candidate.supportedModes) &&
    candidate.supportedModes.length === 1 &&
    candidate.supportedModes[0] === 'local_single_instance' &&
    candidate.safetyEnvelope?.networkAccess === 'loopback_only' &&
    candidate.safetyEnvelope.managerInstances === 'exactly_one' &&
    candidate.safetyEnvelope.operatorBoundary === 'single_local_os_identity' &&
    Array.isArray(candidate.capabilities) &&
    candidate.capabilities.length === 3
  ))
    return false

  const capabilities = candidate.capabilities
  const local = capabilities.find(
    (item) => item?.mode === 'local_single_instance'
  )
  const team = capabilities.find(
    (item) => item?.mode === 'team_single_instance'
  )
  const multi = capabilities.find((item) => item?.mode === 'multi_instance')
  return (
    local?.status === 'supported' &&
    Array.isArray(local.blockerCodes) &&
    local.blockerCodes.length === 0 &&
    team?.status === 'blocked' &&
    Array.isArray(team.blockerCodes) &&
    team.blockerCodes.length > 0 &&
    multi?.status === 'blocked' &&
    Array.isArray(multi.blockerCodes) &&
    multi.blockerCodes.length > 0
  )
}

function updateViewport(): void {
  isMobile.value = window.innerWidth <= 720
}

async function load(): Promise<void> {
  loading.value = true
  error.value = null
  try {
    const response = await api.getDeploymentCapabilities()
    if (!response.success || !response.data)
      throw new Error(response.error || '部署能力报告不可用')
    if (!isCompatibleReport(response.data))
      throw new Error('不支持的部署能力报告版本或安全边界')
    report.value = response.data
  } catch (cause) {
    report.value = null
    error.value = cause instanceof Error ? cause.message : '部署能力报告不可用'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  window.addEventListener('resize', updateViewport)
  void load()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', updateViewport)
})
</script>

<style scoped>
.panel-heading,
.panel-heading > div,
.mode-card header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.panel-heading > div {
  align-items: flex-start;
  flex-direction: column;
  gap: 2px;
}

.panel-heading small,
.read-only-note,
.supported-note {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.panel-state,
.safety-envelope,
.mode-grid {
  margin-top: 16px;
}

.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.mode-card {
  min-width: 0;
  padding: 14px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
}

.mode-card--blocked {
  border-color: var(--el-color-danger-light-7);
  background: var(--el-color-danger-light-9);
}

.supported-note,
.read-only-note {
  margin: 12px 0 0;
  line-height: 1.6;
}

.blocker-list {
  display: grid;
  gap: 10px;
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
}

.blocker-list li {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.blocker-list code {
  overflow-wrap: anywhere;
  color: var(--el-color-danger-dark-2);
  font-size: 11px;
}

.blocker-list span {
  color: var(--el-text-color-regular);
  font-size: 12px;
  line-height: 1.45;
}

@media (max-width: 960px) {
  .mode-grid {
    grid-template-columns: 1fr;
  }
}
</style>
