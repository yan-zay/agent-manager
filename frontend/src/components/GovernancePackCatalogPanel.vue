<template>
  <el-card class="governance-pack-catalog" shadow="never">
    <template #header>
      <div class="catalog-header">
        <div>
          <strong>Governance / Verification Pack 目录</strong>
          <small>本地候选目录 · 先预览、再显式激活</small>
        </div>
        <el-button size="small" :loading="loading" @click="loadCatalog"
          >刷新</el-button
        >
      </div>
    </template>

    <el-alert
      type="warning"
      :closable="false"
      show-icon
      title="当前只支持本地内置与 imported_untrusted 候选；远程市场、发布者身份和签名验证尚未实现。目录出现不代表受信或已激活。"
    />

    <section class="import-panel" aria-label="导入治理包候选">
      <div class="import-heading">
        <div>
          <strong>导入本地候选</strong>
          <small
            >接受完整 export 或 bare
            manifest；先由控制面校验，再保存为不可信候选。</small
          >
        </div>
        <el-tag type="danger" size="small">不会激活</el-tag>
      </div>
      <el-input
        v-model="importText"
        type="textarea"
        :rows="7"
        :disabled="importingCandidate"
        autocomplete="off"
        placeholder="粘贴 ai-factory/governance-pack-export/v1 或 ai-factory/governance-pack/v1 JSON"
      />
      <div class="import-actions">
        <el-button
          type="primary"
          plain
          size="small"
          :loading="validatingImport"
          :disabled="!importText.trim()"
          @click="validateImportCandidate"
        >
          校验并只读预览
        </el-button>
      </div>
      <el-alert
        v-if="importError"
        class="candidate-warning"
        type="error"
        :closable="false"
        show-icon
        title="候选校验或导入失败"
        :description="importError"
      />
      <section v-if="currentImportPreview" class="import-preview">
        <el-alert
          type="warning"
          :closable="false"
          show-icon
          title="校验通过，但只会写入 imported_untrusted 候选"
          description="不会继承 direct execution、verification waiver、任务授权、历史批准或 secret，也不会因导入而生效。"
        />
        <dl class="impact-hashes">
          <div>
            <dt>Manifest SHA-256</dt>
            <dd>
              <code>{{ currentImportPreview.manifestSha256 }}</code>
            </dd>
          </div>
          <div>
            <dt>目标类型</dt>
            <dd>{{ currentImportPreview.targetKind }}</dd>
          </div>
        </dl>
        <details class="manifest-preview" open>
          <summary>完整 Manifest（只读）</summary>
          <pre>{{ prettyJson(currentImportPreview.manifest) }}</pre>
        </details>
        <el-checkbox v-model="importAcknowledged">
          我确认该内容仅作为 imported_untrusted
          候选保存，导入不会激活任何门禁或权限
        </el-checkbox>
        <el-button
          type="warning"
          plain
          size="small"
          :loading="importingCandidate"
          :disabled="!canImportCandidate"
          @click="importCandidate"
        >
          导入为不可信候选
        </el-button>
      </section>
    </section>

    <el-skeleton v-if="loading" :rows="4" animated class="catalog-state" />
    <el-alert
      v-else-if="catalogError"
      type="error"
      :closable="false"
      show-icon
      title="治理包目录加载失败"
      :description="catalogError"
      class="catalog-state"
    />
    <el-empty
      v-else-if="packs.length === 0"
      description="本机没有可预览的治理包候选"
      :image-size="64"
      class="catalog-state"
    />

    <div v-else class="pack-grid">
      <article v-for="pack in packs" :key="pack.id" class="pack-card">
        <header class="pack-heading">
          <div>
            <strong>{{ pack.manifest.name }}</strong>
            <code>{{ pack.packKey }}@{{ pack.version }}</code>
          </div>
          <div class="pack-tags">
            <el-tag
              size="small"
              :type="pack.kind === 'risk_policy' ? 'warning' : 'success'"
            >
              {{ pack.kind === 'risk_policy' ? '风险策略' : '验证模板' }}
            </el-tag>
            <el-tag
              size="small"
              :type="pack.source === 'builtin' ? 'info' : 'danger'"
              :effect="pack.source === 'imported_untrusted' ? 'dark' : 'light'"
            >
              {{
                pack.source === 'builtin' ? '本机内置' : 'imported_untrusted'
              }}
            </el-tag>
          </div>
        </header>

        <p class="pack-description">{{ pack.manifest.description }}</p>
        <dl class="pack-evidence">
          <div>
            <dt>Manifest SHA-256</dt>
            <dd>
              <code class="hash">{{ pack.manifestSha256 }}</code>
            </dd>
          </div>
          <div>
            <dt>兼容数据库 schema</dt>
            <dd>
              {{ pack.manifest.compatibility.minimumDatabaseSchema }}+
              <template
                v-if="pack.manifest.compatibility.maximumDatabaseSchema"
              >
                ～ {{ pack.manifest.compatibility.maximumDatabaseSchema }}
              </template>
            </dd>
          </div>
        </dl>

        <ul class="explanations">
          <li
            v-for="explanation in pack.manifest.explanations"
            :key="explanation"
          >
            {{ explanation }}
          </li>
        </ul>

        <details class="manifest-preview">
          <summary>查看完整 Manifest（只读）</summary>
          <pre>{{ prettyJson(pack.manifest) }}</pre>
        </details>

        <el-alert
          v-if="pack.source === 'imported_untrusted'"
          type="warning"
          :closable="false"
          show-icon
          title="该导入只保存为不可信候选，不继承 direct execution、waiver、任务授权或 secret。"
          class="candidate-warning"
        />

        <section class="preview-controls">
          <label v-if="pack.kind === 'verification_profile'">
            <span>目标仓库绝对路径</span>
            <el-input
              v-model="stateFor(pack.id).projectPath"
              :disabled="
                stateFor(pack.id).previewing || stateFor(pack.id).activating
              "
              placeholder="位于允许项目根目录内的现有仓库"
              @update:model-value="invalidatePreview(pack.id)"
            />
          </label>
          <el-button
            type="primary"
            plain
            size="small"
            :loading="stateFor(pack.id).previewing"
            :disabled="
              pack.kind === 'verification_profile' &&
              !stateFor(pack.id).projectPath.trim()
            "
            @click="previewImpact(pack)"
          >
            预览当前门禁影响
          </el-button>
        </section>

        <el-alert
          v-if="stateFor(pack.id).previewError"
          type="error"
          :closable="false"
          show-icon
          title="未取得安全预览，激活入口保持关闭"
          :description="stateFor(pack.id).previewError || undefined"
          class="preview-result"
        />

        <section
          v-if="safePreview(pack.id)"
          class="preview-result"
          :data-pack-preview="pack.id"
        >
          <div class="impact-heading">
            <strong>已绑定门禁快照的影响预览</strong>
            <el-tag
              size="small"
              :type="
                safePreview(pack.id)?.requiresRelaxationConfirmation
                  ? 'danger'
                  : 'success'
              "
            >
              {{
                safePreview(pack.id)?.requiresRelaxationConfirmation
                  ? '包含门禁放宽'
                  : '未发现门禁放宽'
              }}
            </el-tag>
          </div>
          <dl class="impact-hashes">
            <div>
              <dt>Impact SHA-256</dt>
              <dd>
                <code>{{ safePreview(pack.id)?.impactSha256 }}</code>
              </dd>
            </div>
            <div>
              <dt>Current gate SHA-256</dt>
              <dd>
                <code>{{ safePreview(pack.id)?.currentGateSha256 }}</code>
              </dd>
            </div>
          </dl>
          <div class="impact-columns">
            <div>
              <strong>生效影响</strong>
              <ul>
                <li
                  v-for="effect in safePreview(pack.id)?.effects"
                  :key="effect"
                >
                  {{ effect }}
                </li>
              </ul>
            </div>
            <div>
              <strong>相对当前门禁的放宽</strong>
              <ul v-if="safePreview(pack.id)?.relaxations.length">
                <li
                  v-for="relaxation in safePreview(pack.id)?.relaxations"
                  :key="relaxation"
                >
                  {{ relaxation }}
                </li>
              </ul>
              <p v-else>无</p>
            </div>
          </div>

          <div class="activation-form">
            <label>
              <span>激活理由（10–500 字符）</span>
              <el-input
                v-model="stateFor(pack.id).reason"
                type="textarea"
                :rows="2"
                placeholder="说明目标仓库、门禁变化与人工判断"
              />
            </label>
            <label>
              <span
                >输入固定确认词 <code>{{ activationConfirmation }}</code></span
              >
              <el-input
                v-model="stateFor(pack.id).confirmation"
                autocomplete="off"
                placeholder="必须手工输入完整确认词"
              />
            </label>
            <label v-if="safePreview(pack.id)?.requiresRelaxationConfirmation">
              <span
                >门禁放宽二次确认
                <code>{{ relaxationConfirmation }}</code></span
              >
              <el-input
                v-model="stateFor(pack.id).relaxationConfirmation"
                autocomplete="off"
                placeholder="必须手工输入更强确认词"
              />
            </label>
            <el-button
              class="activate-button"
              type="danger"
              size="small"
              :loading="stateFor(pack.id).activating"
              :disabled="!canActivate(pack.id)"
              @click="activate(pack)"
            >
              激活已预览方案
            </el-button>
          </div>
        </section>
      </article>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useApi } from '../composables/useApi.js'
import {
  GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
  GOVERNANCE_PACK_EXPORT_SCHEMA,
  GOVERNANCE_PACK_RELAXATION_CONFIRMATION,
  type GovernancePackExport,
  type GovernancePackPreview,
  type GovernancePackRecord
} from '../types/governance-pack.js'

interface PackUiState {
  projectPath: string
  preview: GovernancePackPreview | null
  previewing: boolean
  previewError: string | null
  previewProjectPath: string
  reason: string
  confirmation: string
  relaxationConfirmation: string
  activating: boolean
  previewSequence: number
}

const api = useApi()
const packs = ref<GovernancePackRecord[]>([])
const loading = ref(false)
const catalogError = ref<string | null>(null)
const states = reactive<Record<string, PackUiState>>({})
const activationConfirmation = GOVERNANCE_PACK_ACTIVATION_CONFIRMATION
const relaxationConfirmation = GOVERNANCE_PACK_RELAXATION_CONFIRMATION
const importText = ref('')
const importPreview = ref<GovernancePackPreview | null>(null)
const validatedImportText = ref('')
const validatedImportPayload = ref<GovernancePackExport | null>(null)
const importError = ref<string | null>(null)
const validatingImport = ref(false)
const importingCandidate = ref(false)
const importAcknowledged = ref(false)
let importSequence = 0
let catalogSequence = 0

const currentImportPreview = computed(() =>
  validatedImportText.value === importText.value ? importPreview.value : null
)
const canImportCandidate = computed(
  () =>
    Boolean(currentImportPreview.value && validatedImportPayload.value) &&
    importAcknowledged.value &&
    !importingCandidate.value
)

function newState(): PackUiState {
  return {
    projectPath: '',
    preview: null,
    previewing: false,
    previewError: null,
    previewProjectPath: '',
    reason: '',
    confirmation: '',
    relaxationConfirmation: '',
    activating: false,
    previewSequence: 0
  }
}

function stateFor(id: string): PackUiState {
  if (!states[id]) states[id] = newState()
  return states[id]
}

function clearConfirmation(state: PackUiState): void {
  state.reason = ''
  state.confirmation = ''
  state.relaxationConfirmation = ''
}

function invalidatePreview(id: string): void {
  const state = stateFor(id)
  state.previewSequence++
  state.previewing = false
  state.preview = null
  state.previewError = null
  state.previewProjectPath = ''
  clearConfirmation(state)
}

function invalidateImport(): void {
  importSequence++
  validatingImport.value = false
  importPreview.value = null
  validatedImportText.value = ''
  validatedImportPayload.value = null
  importError.value = null
  importAcknowledged.value = false
}

function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

async function validateImportCandidate(): Promise<void> {
  const source = importText.value
  invalidateImport()
  if (!source.trim()) return
  const sequence = ++importSequence
  validatingImport.value = true
  try {
    const parsed = JSON.parse(source) as unknown
    const response = await api.validateGovernancePack(parsed)
    if (sequence !== importSequence || source !== importText.value) return
    if (!response.success || !response.data) {
      throw new Error(response.error || '控制面未返回候选预览')
    }
    if (
      response.data.importedDisposition !== 'candidate_only' ||
      !response.data.manifestSha256
    ) {
      throw new Error('候选预览缺少不可信处置或 Manifest 哈希')
    }
    importPreview.value = response.data
    validatedImportText.value = source
    validatedImportPayload.value = {
      schemaVersion: GOVERNANCE_PACK_EXPORT_SCHEMA,
      manifestSha256: response.data.manifestSha256,
      manifest: response.data.manifest
    }
  } catch (error) {
    if (sequence !== importSequence || source !== importText.value) return
    importError.value =
      error instanceof Error ? error.message : '治理包候选校验失败'
  } finally {
    if (sequence === importSequence) validatingImport.value = false
  }
}

async function importCandidate(): Promise<void> {
  const payload = validatedImportPayload.value
  const source = importText.value
  if (!canImportCandidate.value || !payload) return
  const sequence = ++importSequence
  importingCandidate.value = true
  try {
    const response = await api.importGovernancePack(payload)
    if (sequence !== importSequence || source !== importText.value) return
    if (
      !response.success ||
      !response.data ||
      response.data.source !== 'imported_untrusted' ||
      response.data.manifestSha256 !== payload.manifestSha256
    ) {
      throw new Error(
        response.error || '控制面未确认 imported_untrusted 候选及其哈希'
      )
    }
    importText.value = ''
    importingCandidate.value = false
    invalidateImport()
    await loadCatalog()
    ElMessage.success('已导入 imported_untrusted 候选；没有激活门禁或继承权限')
  } catch (error) {
    if (sequence !== importSequence || source !== importText.value) return
    importError.value =
      error instanceof Error ? error.message : '治理包候选导入失败'
  } finally {
    if (sequence === importSequence) importingCandidate.value = false
  }
}

function safePreview(id: string): GovernancePackPreview | null {
  const state = stateFor(id)
  if (
    !state.preview?.activationReady ||
    !state.preview.impactSha256 ||
    !state.preview.currentGateSha256 ||
    state.previewProjectPath !== state.projectPath.trim()
  ) {
    return null
  }
  return state.preview
}

async function loadCatalog(): Promise<void> {
  const sequence = ++catalogSequence
  loading.value = true
  catalogError.value = null
  try {
    const response = await api.getGovernancePacks()
    if (sequence !== catalogSequence) return
    if (!response.success || !Array.isArray(response.data)) {
      throw new Error(response.error || '治理包目录返回格式无效')
    }
    packs.value = response.data
    for (const pack of packs.value) invalidatePreview(pack.id)
  } catch (error) {
    if (sequence !== catalogSequence) return
    packs.value = []
    catalogError.value =
      error instanceof Error ? error.message : '治理包目录加载失败'
  } finally {
    if (sequence === catalogSequence) loading.value = false
  }
}

async function previewImpact(pack: GovernancePackRecord): Promise<void> {
  const state = stateFor(pack.id)
  invalidatePreview(pack.id)
  const requestSequence = state.previewSequence
  const projectPath = state.projectPath.trim()
  state.previewing = true
  try {
    const response = await api.getGovernancePackImpact(
      pack.id,
      pack.kind === 'verification_profile' ? projectPath : undefined
    )
    if (
      requestSequence !== state.previewSequence ||
      projectPath !== state.projectPath.trim()
    ) {
      return
    }
    if (!response.success || !response.data) {
      throw new Error(response.error || '控制面未返回治理包影响预览')
    }
    const preview = response.data
    if (
      !preview.activationReady ||
      !preview.impactSha256 ||
      !preview.currentGateSha256 ||
      preview.manifestSha256 !== pack.manifestSha256
    ) {
      throw new Error('影响预览缺少目标门禁或哈希绑定')
    }
    state.preview = preview
    state.previewProjectPath = projectPath
  } catch (error) {
    if (
      requestSequence !== state.previewSequence ||
      projectPath !== state.projectPath.trim()
    ) {
      return
    }
    state.previewError =
      error instanceof Error ? error.message : '治理包影响预览失败'
  } finally {
    if (requestSequence === state.previewSequence) state.previewing = false
  }
}

function canActivate(id: string): boolean {
  const state = stateFor(id)
  const preview = safePreview(id)
  if (!preview || state.activating) return false
  if (state.reason.trim().length < 10 || state.reason.trim().length > 500)
    return false
  if (state.confirmation !== activationConfirmation) return false
  return (
    !preview.requiresRelaxationConfirmation ||
    state.relaxationConfirmation === relaxationConfirmation
  )
}

async function activate(pack: GovernancePackRecord): Promise<void> {
  const state = stateFor(pack.id)
  const preview = safePreview(pack.id)
  if (!preview || !canActivate(pack.id) || !preview.impactSha256) return
  state.activating = true
  try {
    const response = await api.activateGovernancePack(pack.id, {
      confirmation: state.confirmation,
      expectedManifestSha256: preview.manifestSha256,
      expectedImpactSha256: preview.impactSha256,
      reason: state.reason.trim(),
      ...(pack.kind === 'verification_profile'
        ? { projectPath: state.previewProjectPath }
        : {}),
      ...(preview.requiresRelaxationConfirmation
        ? { relaxationConfirmation: state.relaxationConfirmation }
        : {})
    })
    if (!response.success) throw new Error(response.error || '治理包激活失败')
    invalidatePreview(pack.id)
    ElMessage.success('治理包已按预览哈希激活；运行准入仍会重评估当前门禁')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '治理包激活失败')
  } finally {
    state.activating = false
  }
}

onMounted(() => {
  void loadCatalog()
})

watch(importText, () => {
  if (validatedImportText.value !== importText.value) invalidateImport()
})
</script>

<style scoped>
.governance-pack-catalog {
  margin-top: 16px;
}

.catalog-header,
.catalog-header > div,
.pack-heading,
.pack-heading > div,
.pack-tags,
.impact-heading {
  display: flex;
  align-items: center;
  gap: 8px;
}

.catalog-header,
.pack-heading,
.impact-heading {
  justify-content: space-between;
}

.catalog-header > div,
.pack-heading > div:first-child {
  align-items: flex-start;
  flex-direction: column;
  gap: 2px;
}

.catalog-header small,
.pack-description,
.pack-evidence dt,
.preview-controls label,
.activation-form label {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.catalog-state {
  margin-top: 16px;
}

.import-panel,
.import-preview {
  display: grid;
  gap: 10px;
  margin-top: 16px;
  padding: 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-extra-light);
}

.import-heading,
.import-heading > div,
.import-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.import-heading {
  justify-content: space-between;
}

.import-heading > div {
  align-items: flex-start;
  flex-direction: column;
  gap: 2px;
}

.import-heading small {
  color: var(--el-text-color-secondary);
}

.manifest-preview {
  margin-top: 10px;
}

.manifest-preview summary {
  color: var(--el-color-primary);
  cursor: pointer;
  font-size: 12px;
}

.manifest-preview pre {
  max-height: 360px;
  margin: 8px 0 0;
  padding: 10px;
  overflow: auto;
  border-radius: 6px;
  background: var(--el-bg-color);
  font-size: 11px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.pack-grid {
  display: grid;
  gap: 14px;
  margin-top: 16px;
}

.pack-card {
  padding: 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}

.pack-heading code {
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.pack-description {
  margin: 10px 0;
  line-height: 1.6;
}

.pack-evidence,
.impact-hashes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
}

.pack-evidence div,
.impact-hashes div {
  min-width: 0;
  padding: 9px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
}

.pack-evidence dt,
.impact-hashes dt {
  margin-bottom: 4px;
}

.pack-evidence dd,
.impact-hashes dd {
  margin: 0;
}

.hash,
.impact-hashes code {
  display: block;
  overflow-wrap: anywhere;
  font-size: 11px;
}

.explanations,
.impact-columns ul {
  margin: 10px 0 0;
  padding-left: 20px;
  line-height: 1.7;
}

.candidate-warning,
.preview-result {
  margin-top: 12px;
}

.preview-controls,
.activation-form {
  display: grid;
  gap: 10px;
  margin-top: 14px;
}

.preview-controls label,
.activation-form label {
  display: grid;
  gap: 6px;
}

.preview-controls > .el-button,
.activate-button {
  justify-self: start;
}

.preview-result {
  padding: 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-extra-light);
}

.impact-hashes {
  margin-top: 10px;
}

.impact-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-top: 12px;
}

.impact-columns > div {
  padding: 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-bg-color);
}

.impact-columns p {
  margin-bottom: 0;
  color: var(--el-text-color-secondary);
}

@media (max-width: 720px) {
  .catalog-header,
  .pack-heading,
  .impact-heading {
    align-items: flex-start;
    flex-direction: column;
  }

  .pack-tags {
    flex-wrap: wrap;
  }

  .pack-evidence,
  .impact-hashes,
  .impact-columns {
    grid-template-columns: 1fr;
  }
}
</style>
