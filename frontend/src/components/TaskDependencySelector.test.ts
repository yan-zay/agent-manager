import { defineComponent, h } from 'vue'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import TaskDependencySelector from './TaskDependencySelector.vue'

const SelectStub = defineComponent({
  name: 'ElSelect',
  props: {
    modelValue: { type: Array, default: () => [] }
  },
  emits: ['update:modelValue'],
  setup(_props, { slots }) {
    return () => h('div', { class: 'select-stub' }, slots.default?.())
  }
})

function mountSelector(modelValue: string[]) {
  return mount(TaskDependencySelector, {
    props: {
      modelValue,
      candidates: [
        {
          id: '9223372036854775807',
          name: '最大 BIGINT 上游',
          status: 'executing',
          projectName: '服务 A'
        },
        {
          id: '9007199254740993',
          name: '失败上游',
          status: 'failed',
          projectPath: 'D:/repos/service-b'
        },
        {
          id: '13',
          name: '完成上游',
          status: 'completed'
        }
      ]
    },
    global: {
      stubs: {
        ElSelect: SelectStub,
        ElOption: {
          props: ['label', 'value'],
          template: '<div class="option-stub"><slot />{{ label }}</div>'
        },
        ElAlert: {
          props: ['title', 'description', 'type'],
          template: '<div class="alert-stub" :data-type="type">{{ title }} {{ description }}</div>'
        }
      }
    }
  })
}

describe('TaskDependencySelector', () => {
  it('emits exact BIGINT strings without numeric coercion', async () => {
    const wrapper = mountSelector([])
    wrapper.findComponent(SelectStub).vm.$emit('update:modelValue', [
      '9223372036854775807',
      '9007199254740993'
    ])
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toEqual([
      '9223372036854775807',
      '9007199254740993'
    ])
    expect(wrapper.text()).toContain('#9223372036854775807')
  })

  it('makes waiting and terminal blockers explicit', () => {
    const waiting = mountSelector(['9223372036854775807'])
    expect(waiting.text()).toContain('新任务将等待 1 个未完成的上游')
    expect(waiting.text()).toContain('不存在自动 dispatch')

    const failed = mountSelector(['9007199254740993'])
    expect(failed.text()).toContain('已选择 1 个失败或取消的上游')
    expect(failed.text()).toContain('新任务将保持阻断')
  })

  it('shows completed-only selection as ready but still server-validated', () => {
    const wrapper = mountSelector(['13'])
    expect(wrapper.text()).toContain('所选上游均已完成')
    expect(wrapper.text()).toContain('后端在同一事务重新检查')
    expect(wrapper.text()).toContain('依赖满足也不会自动启动任务')
  })
})
