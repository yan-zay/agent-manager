<template>
  <el-card class="harness-catalog" shadow="never">
    <template #header>
      <div class="catalog-header">
        <div>
          <strong>Agent Harness 契约目录</strong>
          <small>只有已注册且满足角色契约的 Provider 才能被显式选择</small>
        </div>
        <div class="catalog-counts">
          <el-tag type="success" size="small">
            已注册 {{ inventory?.providers.length || 0 }}
          </el-tag>
          <el-tag
            v-if="inventory?.candidates.length"
            type="warning"
            size="small"
          >
            实验候选 {{ inventory.candidates.length }}
          </el-tag>
        </div>
      </div>
    </template>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="Provider 能力由控制面注册表声明并在保存时重新校验；本页标签不是实际运行证据，权威证据仍是 run 配置快照和 invocation span。"
    />

    <el-skeleton v-if="loading" :rows="4" animated class="catalog-loading" />
    <el-alert
      v-else-if="error"
      type="error"
      :closable="false"
      show-icon
      title="Provider 契约目录加载失败"
      :description="error"
      class="catalog-state"
    />
    <el-empty
      v-else-if="!inventory || inventory.providers.length === 0"
      description="没有已注册的 Provider；角色配置不可安全变更"
      :image-size="64"
      class="catalog-state"
    />

    <div v-else class="provider-grid">
      <article
        v-for="provider in inventory.providers"
        :key="provider.providerId"
        class="provider-card"
      >
        <header class="provider-heading">
          <div>
            <strong>{{ provider.displayName }}</strong>
            <code>{{ provider.providerId }}</code>
          </div>
          <div class="provider-meta">
            <el-tag size="small" type="info"
              >v{{ provider.adapterVersion }}</el-tag
            >
            <el-tag
              size="small"
              :type="provider.origin === 'builtin' ? 'info' : 'success'"
            >
              {{ provider.origin === 'builtin' ? '内置' : '受信编译' }}
            </el-tag>
          </div>
        </header>

        <p class="contract-meta">
          契约 {{ provider.contract }} · schema {{ provider.schemaVersion }} ·
          默认命令
          <code>{{ provider.defaultExecutable }}</code>
        </p>

        <section class="role-contracts" aria-label="角色契约">
          <div v-for="role in roles" :key="role" class="role-contract">
            <el-tag
              size="small"
              :type="roleError(provider, role) ? 'danger' : 'success'"
              :effect="roleError(provider, role) ? 'plain' : 'light'"
            >
              {{ role }} ·
              {{ roleError(provider, role) ? '不可选择' : '契约通过' }}
            </el-tag>
            <span v-if="roleError(provider, role)">
              禁用原因：{{ roleError(provider, role) }}
            </span>
          </div>
        </section>

        <dl class="capability-grid">
          <div v-for="item in capabilityItems(provider)" :key="item.label">
            <dt>{{ item.label }}</dt>
            <dd>
              <el-tag :type="item.enabled ? 'success' : 'danger'" size="small">
                {{ item.enabled ? '支持' : '不支持' }}
              </el-tag>
              <span v-if="item.detail">{{ item.detail }}</span>
            </dd>
          </div>
        </dl>

        <p class="activation-note">
          不会自动激活；选择后仍需显式保存角色配置。
        </p>
      </article>
    </div>

    <section v-if="inventory?.candidates.length" class="candidate-section">
      <div class="candidate-title">
        <strong>实验候选评估</strong>
        <span>研究记录不含 Adapter factory，不能被角色配置选择</span>
      </div>
      <article
        v-for="candidate in inventory.candidates"
        :key="candidate.providerId"
        class="candidate-card"
      >
        <header>
          <div>
            <strong>{{ candidate.displayName }}</strong>
            <code>{{ candidate.providerId }}</code>
          </div>
          <el-tag type="warning" effect="dark" size="small">
            实验候选 · 不可选择
          </el-tag>
        </header>
        <p>
          上游 {{ candidate.upstreamVersion }} · 评估于
          {{ candidate.assessedAt }} ·
          <el-link
            :href="candidate.source"
            target="_blank"
            rel="noopener noreferrer"
            type="primary"
          >
            研究来源
          </el-link>
        </p>
        <div class="candidate-gaps">
          <strong>禁用原因</strong>
          <ul>
            <li v-for="gap in candidate.contractGaps" :key="gap">{{ gap }}</li>
          </ul>
        </div>
        <p class="candidate-no-action">
          本界面不提供安装或启用入口；只有经过契约实现、验证并编译注册后才可能进入已注册目录。
        </p>
      </article>
    </section>
  </el-card>
</template>

<script setup lang="ts">
import type {
  HarnessRole,
  ProviderCapabilityManifest,
  ProviderInventory
} from '../types/provider.js'
import { getProviderRoleContractError } from '../types/provider.js'

defineProps<{
  inventory: ProviderInventory | null
  loading?: boolean
  error?: string | null
}>()

const roles: HarnessRole[] = ['A', 'B', 'C']

function roleError(
  provider: ProviderCapabilityManifest,
  role: HarnessRole
): string | null {
  return getProviderRoleContractError(provider, role)
}

function capabilityItems(provider: ProviderCapabilityManifest) {
  const { sandbox, evidence, lifecycle } = provider.capabilities
  return [
    { label: '只读审查', enabled: sandbox.readOnly },
    { label: '受控工作区写入', enabled: sandbox.workspaceWrite },
    {
      label: '结构化事件与错误',
      enabled: evidence.structuredErrors,
      detail: evidence.resultTransport.toUpperCase()
    },
    { label: '精确 Token 证据', enabled: evidence.exactTokenUsage },
    { label: '任务级取消', enabled: lifecycle.taskScopedCancellation },
    { label: '一次性进程', enabled: lifecycle.disposableProcess }
  ]
}
</script>

<style scoped>
.harness-catalog {
  margin-top: 16px;
}

.catalog-header,
.catalog-header > div,
.catalog-counts,
.provider-heading,
.provider-heading > div,
.provider-meta,
.candidate-title,
.candidate-card header,
.candidate-card header > div {
  display: flex;
  align-items: center;
  gap: 8px;
}

.catalog-header,
.provider-heading,
.candidate-title,
.candidate-card header {
  justify-content: space-between;
}

.catalog-header > div:first-child,
.provider-heading > div:first-child,
.candidate-card header > div:first-child {
  align-items: flex-start;
  flex-direction: column;
  gap: 2px;
}

.catalog-header small,
.candidate-title span,
.contract-meta,
.activation-note,
.candidate-card > p,
.candidate-no-action {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.catalog-loading,
.catalog-state {
  margin-top: 16px;
}

.provider-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(310px, 1fr));
  gap: 14px;
  margin-top: 16px;
}

.provider-card,
.candidate-card {
  padding: 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
}

.provider-card code,
.candidate-card code {
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.contract-meta {
  margin: 10px 0;
  line-height: 1.6;
}

.role-contracts {
  display: grid;
  gap: 7px;
  padding: 10px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
}

.role-contract {
  display: flex;
  align-items: center;
  gap: 8px;
}

.role-contract span {
  color: var(--el-color-danger);
  font-size: 11px;
}

.capability-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px 12px;
  margin: 14px 0 0;
}

.capability-grid div {
  min-width: 0;
}

.capability-grid dt {
  margin-bottom: 4px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.capability-grid dd {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 11px;
}

.activation-note {
  margin: 14px 0 0;
}

.candidate-section {
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.candidate-title {
  margin-bottom: 10px;
}

.candidate-card {
  border-color: var(--el-color-warning-light-5);
  background: var(--el-color-warning-light-9);
}

.candidate-card > p {
  margin: 8px 0;
}

.candidate-gaps {
  color: var(--el-text-color-regular);
  font-size: 12px;
}

.candidate-gaps ul {
  margin: 6px 0 0;
  padding-left: 20px;
  line-height: 1.7;
}

.candidate-no-action {
  margin-bottom: 0 !important;
}

@media (max-width: 720px) {
  .catalog-header,
  .candidate-title,
  .candidate-card header {
    align-items: flex-start;
    flex-direction: column;
  }

  .provider-grid,
  .capability-grid {
    grid-template-columns: 1fr;
  }
}
</style>
