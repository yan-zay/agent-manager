import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import GovernancePackCatalogPanel from './GovernancePackCatalogPanel.vue'
import {
  GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
  GOVERNANCE_PACK_EXPORT_SCHEMA,
  GOVERNANCE_PACK_RELAXATION_CONFIRMATION,
  type GovernancePackManifest,
  type GovernancePackRecord
} from '../types/governance-pack.js'

const apiMocks = vi.hoisted(() => ({
  getGovernancePacks: vi.fn(),
  validateGovernancePack: vi.fn(),
  importGovernancePack: vi.fn(),
  getGovernancePackImpact: vi.fn(),
  activateGovernancePack: vi.fn()
}))
const messageMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))

vi.mock('../composables/useApi.js', () => ({ useApi: () => apiMocks }))
vi.mock('element-plus', () => ({ ElMessage: messageMocks }))

const HASH = (character: string) => character.repeat(64)
const riskManifest: GovernancePackManifest = {
  schemaVersion: 'ai-factory/governance-pack/v1',
  packKey: 'builtin/risk-balanced',
  kind: 'risk_policy' as const,
  version: '1.0.0',
  name: '平衡风险策略',
  description: '保留本机高风险门禁。',
  explanations: ['不会开启 direct execution。'],
  compatibility: { minimumDatabaseSchema: 22 },
  payload: { policy: { maxDirectChangedFiles: 25 } }
}
const verificationManifest: GovernancePackManifest = {
  schemaVersion: 'ai-factory/governance-pack/v1',
  packKey: 'custom/node-standard',
  kind: 'verification_profile' as const,
  version: '1.0.0',
  name: '不可信 Node 门禁候选',
  description: '供本地人工检查。',
  explanations: ['全部命令 required。'],
  compatibility: { minimumDatabaseSchema: 22 },
  payload: {
    profileName: 'node-standard',
    commands: [
      {
        name: 'test',
        command: 'npm test',
        required: true as const,
        timeout: 120000
      }
    ]
  }
}
const riskPack: GovernancePackRecord = {
  id: '1',
  packKey: riskManifest.packKey,
  kind: riskManifest.kind,
  version: riskManifest.version,
  schemaVersion: riskManifest.schemaVersion,
  manifest: riskManifest,
  manifestSha256: HASH('a'),
  source: 'builtin' as const,
  createdBy: 'system',
  createdAt: '2026-08-20T00:00:00.000Z'
}
const verificationPack: GovernancePackRecord = {
  id: '2',
  packKey: verificationManifest.packKey,
  kind: verificationManifest.kind,
  version: verificationManifest.version,
  schemaVersion: verificationManifest.schemaVersion,
  manifest: verificationManifest,
  manifestSha256: HASH('b'),
  source: 'imported_untrusted' as const,
  createdBy: 'local-user',
  createdAt: '2026-08-20T00:00:00.000Z'
}

function impact(
  pack: GovernancePackRecord = riskPack,
  relaxations: string[] = []
) {
  return {
    manifest: pack.manifest,
    manifestSha256: pack.manifestSha256,
    targetKind:
      pack.kind === 'risk_policy'
        ? ('global' as const)
        : ('repository' as const),
    requiresProjectPath: pack.kind === 'verification_profile',
    importedDisposition: 'candidate_only' as const,
    inheritedAuthorities: {
      directExecution: false as const,
      verificationWaiver: false as const,
      taskAuthorization: false as const
    },
    effects: ['替换目标门禁内容'],
    relaxations,
    requiresRelaxationConfirmation: relaxations.length > 0,
    activationReady: true,
    targetKeySha256: HASH('c'),
    currentGateSha256: HASH('d'),
    impactSha256: pack.id === '1' ? HASH('e') : HASH('f')
  }
}

const InputStub = defineComponent({
  props: {
    modelValue: { type: String, default: '' },
    type: { type: String, default: 'text' },
    disabled: { type: Boolean, default: false }
  },
  emits: ['update:modelValue'],
  setup(props, { emit, attrs }) {
    return () =>
      h(props.type === 'textarea' ? 'textarea' : 'input', {
        ...attrs,
        class: ['input-stub', attrs.class],
        value: props.modelValue,
        disabled: props.disabled,
        onInput: (event: Event) =>
          emit('update:modelValue', (event.target as HTMLInputElement).value)
      })
  }
})

const CheckboxStub = defineComponent({
  props: { modelValue: { type: Boolean, default: false } },
  emits: ['update:modelValue'],
  setup(props, { emit, slots }) {
    return () =>
      h('label', [
        h('input', {
          class: 'checkbox-stub',
          type: 'checkbox',
          checked: props.modelValue,
          onChange: () => emit('update:modelValue', !props.modelValue)
        }),
        slots.default?.()
      ])
  }
})

function mountPanel() {
  return mount(GovernancePackCatalogPanel, {
    global: {
      stubs: {
        'el-card': {
          template: '<section><slot name="header" /><slot /></section>'
        },
        'el-button': {
          template:
            '<button type="button" :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
          props: ['disabled'],
          emits: ['click']
        },
        'el-input': InputStub,
        'el-checkbox': CheckboxStub,
        'el-alert': {
          template:
            '<div class="alert-stub">{{ title }} {{ description }}</div>',
          props: ['title', 'description']
        },
        'el-tag': { template: '<span><slot /></span>' },
        'el-skeleton': true,
        'el-empty': true
      }
    }
  })
}

function button(
  wrapper: ReturnType<typeof mountPanel>,
  label: string,
  index = 0
) {
  const matches = wrapper
    .findAll('button')
    .filter((item) => item.text().includes(label))
  const result = matches[index]
  if (!result) throw new Error(`Button not found: ${label}[${index}]`)
  return result
}

describe('GovernancePackCatalogPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.getGovernancePacks.mockResolvedValue({
      success: true,
      data: [riskPack, verificationPack]
    })
    apiMocks.validateGovernancePack.mockResolvedValue({
      success: true,
      data: {
        ...impact(verificationPack),
        activationReady: false,
        currentGateSha256: undefined,
        impactSha256: undefined
      }
    })
    apiMocks.importGovernancePack.mockResolvedValue({
      success: true,
      data: verificationPack
    })
    apiMocks.getGovernancePackImpact.mockImplementation((id: string) => ({
      success: true,
      data:
        id === '1'
          ? impact(riskPack)
          : impact(verificationPack, ['减少 required 命令'])
    }))
    apiMocks.activateGovernancePack.mockResolvedValue({
      success: true,
      data: { id: '9' }
    })
  })

  it('mounts a complete read-only catalog and labels imported candidates as untrusted', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(apiMocks.getGovernancePacks).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('Governance / Verification Pack 目录')
    expect(wrapper.text()).toContain('imported_untrusted')
    expect(wrapper.text()).toContain(
      '不继承 direct execution、waiver、任务授权或 secret'
    )
    const manifests = wrapper
      .findAll('.manifest-preview pre')
      .map((item) => item.text())
    expect(
      manifests.some((text) => text.includes('maxDirectChangedFiles'))
    ).toBe(true)
    expect(manifests.some((text) => text.includes('npm test'))).toBe(true)
  })

  it('validates a bare manifest, previews the normalized payload, and imports only an untrusted candidate', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const importInput = wrapper.find('textarea[placeholder*="粘贴"]')
    await importInput.setValue(JSON.stringify(verificationManifest))
    await button(wrapper, '校验并只读预览').trigger('click')
    await flushPromises()

    expect(apiMocks.validateGovernancePack).toHaveBeenCalledWith(
      verificationManifest
    )
    expect(wrapper.text()).toContain(
      '校验通过，但只会写入 imported_untrusted 候选'
    )
    expect(wrapper.text()).toContain(
      '不会继承 direct execution、verification waiver、任务授权'
    )
    expect(wrapper.find('.import-preview pre').text()).toContain('npm test')

    await wrapper.find('.checkbox-stub').setValue(true)
    const importButton = button(wrapper, '导入为不可信候选')
    expect(importButton.attributes('disabled')).toBeUndefined()
    await importButton.trigger('click')
    await flushPromises()

    expect(apiMocks.importGovernancePack).toHaveBeenCalledWith({
      schemaVersion: GOVERNANCE_PACK_EXPORT_SCHEMA,
      manifestSha256: verificationPack.manifestSha256,
      manifest: verificationManifest
    })
    expect(messageMocks.success).toHaveBeenCalledWith(
      '已导入 imported_untrusted 候选；没有激活门禁或继承权限'
    )
  })

  it('binds normal activation to manifest and impact hashes plus the fixed confirmation', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const riskCard = wrapper.findAll('.pack-card')[0]
    await riskCard.find('button').trigger('click')
    await flushPromises()

    const fields = riskCard.findAll('.activation-form .input-stub')
    await fields[0].setValue('确认平衡风险策略继续保留现有门禁')
    await fields[1].setValue(GOVERNANCE_PACK_ACTIVATION_CONFIRMATION)
    const activateButton = riskCard.find('.activate-button')
    expect(activateButton.attributes('disabled')).toBeUndefined()
    await activateButton.trigger('click')
    await flushPromises()

    expect(apiMocks.activateGovernancePack).toHaveBeenCalledWith('1', {
      confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
      expectedManifestSha256: riskPack.manifestSha256,
      expectedImpactSha256: HASH('e'),
      reason: '确认平衡风险策略继续保留现有门禁'
    })
  })

  it('invalidates repository preview on path drift and requires the stronger relaxation confirmation', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    const packCard = wrapper.findAll('.pack-card')[1]
    const projectPath = packCard.find('.preview-controls .input-stub')
    await projectPath.setValue('D:/repos/demo')
    await packCard.find('.preview-controls button').trigger('click')
    await flushPromises()

    let fields = packCard.findAll('.activation-form .input-stub')
    await fields[0].setValue('人工确认该仓库门禁放宽的影响与边界')
    await fields[1].setValue(GOVERNANCE_PACK_ACTIVATION_CONFIRMATION)
    expect(
      packCard.find('.activate-button').attributes('disabled')
    ).toBeDefined()
    await fields[2].setValue(GOVERNANCE_PACK_RELAXATION_CONFIRMATION)
    expect(
      packCard.find('.activate-button').attributes('disabled')
    ).toBeUndefined()

    await projectPath.setValue('D:/repos/other')
    expect(packCard.find('.activation-form').exists()).toBe(false)
    expect(packCard.text()).not.toContain(HASH('f'))

    await packCard.find('.preview-controls button').trigger('click')
    await flushPromises()
    fields = packCard.findAll('.activation-form .input-stub')
    expect(fields[0].element.getAttribute('value')).toBe('')
    expect(fields[1].element.getAttribute('value')).toBe('')
    expect(fields[2].element.getAttribute('value')).toBe('')

    await fields[0].setValue('确认新目标仓库的门禁放宽影响与边界')
    await fields[1].setValue(GOVERNANCE_PACK_ACTIVATION_CONFIRMATION)
    await fields[2].setValue(GOVERNANCE_PACK_RELAXATION_CONFIRMATION)
    await packCard.find('.activate-button').trigger('click')
    await flushPromises()
    expect(apiMocks.activateGovernancePack).toHaveBeenCalledWith('2', {
      confirmation: GOVERNANCE_PACK_ACTIVATION_CONFIRMATION,
      expectedManifestSha256: verificationPack.manifestSha256,
      expectedImpactSha256: HASH('f'),
      reason: '确认新目标仓库的门禁放宽影响与边界',
      projectPath: 'D:/repos/other',
      relaxationConfirmation: GOVERNANCE_PACK_RELAXATION_CONFIRMATION
    })
  })
})
