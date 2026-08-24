import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import DeploymentCapabilityPanel from './DeploymentCapabilityPanel.vue'

const apiMocks = vi.hoisted(() => ({
  getDeploymentCapabilities: vi.fn()
}))

vi.mock('../composables/useApi.js', () => ({ useApi: () => apiMocks }))

const report = {
  schemaVersion: 1 as const,
  currentMode: 'local_single_instance' as const,
  supportedModes: ['local_single_instance'] as ['local_single_instance'],
  safetyEnvelope: {
    networkAccess: 'loopback_only' as const,
    managerInstances: 'exactly_one' as const,
    operatorBoundary: 'single_local_os_identity' as const
  },
  capabilities: [
    {
      mode: 'local_single_instance' as const,
      status: 'supported' as const,
      blockerCodes: []
    },
    {
      mode: 'team_single_instance' as const,
      status: 'blocked' as const,
      blockerCodes: ['RBAC_NOT_IMPLEMENTED', 'MANAGED_SECRETS_NOT_IMPLEMENTED']
    },
    {
      mode: 'multi_instance' as const,
      status: 'blocked' as const,
      blockerCodes: [
        'END_TO_END_WRITER_FENCING_NOT_VALIDATED',
        'NETWORK_PARTITION_CHAOS_NOT_VALIDATED'
      ]
    }
  ]
}

function mountPanel() {
  return mount(DeploymentCapabilityPanel, {
    global: {
      stubs: {
        'el-card': {
          template: '<section><slot name="header" /><slot /></section>'
        },
        'el-tag': { template: '<span><slot /></span>' },
        'el-alert': {
          props: ['title', 'description'],
          template: '<div>{{ title }} {{ description }}</div>'
        },
        'el-skeleton': { template: '<div>加载中</div>' },
        'el-descriptions': { template: '<dl><slot /></dl>' },
        'el-descriptions-item': {
          props: ['label'],
          template: '<div><dt>{{ label }}</dt><dd><slot /></dd></div>'
        }
      }
    }
  })
}

describe('DeploymentCapabilityPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiMocks.getDeploymentCapabilities.mockResolvedValue({
      success: true,
      data: structuredClone(report)
    })
  })

  it('renders the fixed local boundary and Chinese explanations for blocked modes', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    expect(apiMocks.getDeploymentCapabilities).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('当前版本仅支持本地单实例运行')
    expect(wrapper.text()).toContain('仅回环地址')
    expect(wrapper.text()).toContain('团队单实例已阻断')
    expect(wrapper.text()).toContain('RBAC_NOT_IMPLEMENTED')
    expect(wrapper.text()).toContain('尚未实现基于角色的访问控制')
    expect(wrapper.text()).toContain('END_TO_END_WRITER_FENCING_NOT_VALIDATED')
    expect(wrapper.text()).toContain('端到端写入 fencing 尚未完成验证')
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('fails closed when the read-only capability report cannot be loaded', async () => {
    apiMocks.getDeploymentCapabilities.mockResolvedValue({
      success: false,
      error: '能力报告不可用'
    })

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('部署能力报告加载失败')
    expect(wrapper.text()).toContain('能力报告不可用')
    expect(wrapper.text()).not.toContain('已支持')
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('keeps unknown blockers visible with a fail-closed explanation', async () => {
    const data = structuredClone(report)
    data.capabilities[1].blockerCodes = ['FUTURE_SECURITY_GATE']
    apiMocks.getDeploymentCapabilities.mockResolvedValue({
      success: true,
      data
    })

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('FUTURE_SECURITY_GATE')
    expect(wrapper.text()).toContain('未识别的阻断项；按阻断处理')
  })

  it('rejects an incompatible report instead of rendering a supported mode', async () => {
    apiMocks.getDeploymentCapabilities.mockResolvedValue({
      success: true,
      data: { ...structuredClone(report), schemaVersion: 2 }
    })

    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('不支持的部署能力报告版本或安全边界')
    expect(wrapper.text()).not.toContain('已支持')
  })
})
