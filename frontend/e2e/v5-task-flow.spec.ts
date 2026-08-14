import { expect, test as base, type Page } from '@playwright/test'

interface ApiEnvelope<T> {
  success: boolean
  data: T
}

interface TaskFixture {
  id: string
  name: string
  requirement: string
}

interface ContentLimitSnapshot {
  agents: Record<'A' | 'B' | 'C', { inputChars: number; outputChars: number }>
}

interface MonitoringSnapshot {
  summary: {
    totalInvocations: number
    inputChars: number
    outputChars: number
  }
}

interface IterationConfigSnapshot {
  maxPlanIterations: number
  maxExecutionIterations: number
}

interface AgentConfigSnapshot {
  role: 'A' | 'B' | 'C'
  model?: string
  reasoningEffort?: string
  serviceTier?: string
}

interface Fixtures {
  consoleErrors: string[]
  createdTaskIds: string[]
  task: TaskFixture
  iterationConfig: IterationConfigSnapshot
  controlHeaders: Record<string, string>
}

const test = base.extend<Fixtures>({
  controlHeaders: async ({ request }, use) => {
    const trustedOrigin = `http://localhost:${process.env.AI_FACTORY_E2E_FRONTEND_PORT || '5174'}`
    const backendPort = process.env.AI_FACTORY_E2E_BACKEND_PORT || '3101'
    const response = await request.get(`http://localhost:${backendPort}/api/v1/control-session`, {
      headers: { Origin: trustedOrigin }
    })
    expect(response.ok()).toBeTruthy()
    const payload = (await response.json()) as ApiEnvelope<{ token: string }>
    await use({
      Origin: trustedOrigin,
      'x-ai-factory-control-token': payload.data.token
    })
  },
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = []
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text())
    })

    await use(errors)
    expect(errors, '页面不应产生 console.error').toEqual([])
  },

  createdTaskIds: async ({ request, controlHeaders }, use) => {
    const taskIds: string[] = []
    await use(taskIds)

    for (const taskId of taskIds) {
      const response = await request.delete(`/api/v1/tasks/${taskId}`, { headers: controlHeaders })
      expect([200, 404]).toContain(response.status())
    }
  },

  task: async ({ request, createdTaskIds, controlHeaders }, use, testInfo) => {
    const suffix = `${Date.now()}-${testInfo.parallelIndex}-${testInfo.retry}`
    const name = `e2e-task-${suffix}`
    const requirement = `E2E isolated fixture ${suffix}`
    const response = await request.post('/api/v1/tasks', {
      data: { name, requirement },
      headers: controlHeaders
    })

    expect(response.ok()).toBeTruthy()
    const body = (await response.json()) as ApiEnvelope<{
      id: string | number
    }>
    expect(body.success).toBe(true)

    const task = { id: String(body.data.id), name, requirement }
    createdTaskIds.push(task.id)
    await use(task)
  },

  iterationConfig: async ({ request, controlHeaders }, use) => {
    const response = await request.get('/api/v1/settings/iterations')
    expect(response.ok()).toBeTruthy()
    const original = (await response.json()) as ApiEnvelope<IterationConfigSnapshot>

    await use(original.data)

    const restoreResponse = await request.put('/api/v1/settings/iterations', {
      data: original.data,
      headers: controlHeaders
    })
    expect(restoreResponse.ok()).toBeTruthy()
  }
})

async function openTask(page: Page, task: TaskFixture): Promise<void> {
  await page.goto('/')
  await expect(page.locator('.task-console')).toBeVisible()
  await page.getByPlaceholder('搜索任务...').fill(task.name)

  const taskItem = page.locator('.task-item').filter({ hasText: task.name })
  await expect(taskItem).toHaveCount(1)
  await taskItem.click()
  await expect(page.locator('.chat-header h2')).toHaveText(task.name)
}

test.describe('V5 任务控制台', () => {
  test('加载并查看自己的任务夹具', async ({ page, task, consoleErrors }) => {
    await openTask(page, task)

    await expect(page.locator('.chat-header-tags .el-tag').first()).toContainText('方案规划')
    await expect(page.locator('.requirement-box')).toContainText(task.requirement)
    await expect(page.locator('.chat-messages')).toBeVisible()
    await expect(page.getByRole('region', { name: '历史消息' })).toBeVisible()
    await expect(page.getByRole('complementary', { name: '执行过程与任务证据' })).toBeVisible()

    await page.getByRole('button', { name: '专注查看' }).click()
    await expect(page.getByRole('button', { name: '退出专注' })).toBeVisible()
    await expect(page.getByRole('complementary', { name: '执行过程与任务证据' })).toBeHidden()
    await page.getByRole('button', { name: '退出专注' }).click()
    await expect(page.getByRole('complementary', { name: '执行过程与任务证据' })).toBeVisible()
    expect(consoleErrors).toEqual([])
  })

  test('通过界面创建任务并精确清理', async ({ page, createdTaskIds, consoleErrors }) => {
    const name = `e2e-ui-${Date.now()}`
    await page.goto('/')
    await page.getByRole('button', { name: '新建任务' }).click()
    await expect(page.getByRole('dialog', { name: '新建任务' })).toBeVisible()
    await page.getByPlaceholder('输入任务名称').fill(name)
    await page.getByPlaceholder('描述你的需求...').fill('UI creation fixture')

    const responsePromise = page.waitForResponse(
      response => response.url().endsWith('/api/v1/tasks') && response.request().method() === 'POST'
    )
    await page
      .getByRole('dialog', { name: '新建任务' })
      .getByRole('button', { name: '创建' })
      .click()
    const response = await responsePromise
    expect(response.ok()).toBeTruthy()

    const body = (await response.json()) as ApiEnvelope<{
      id: string | number
    }>
    createdTaskIds.push(String(body.data.id))
    await expect(page.getByRole('dialog', { name: '新建任务' })).toBeHidden()
    await page.getByPlaceholder('搜索任务...').fill(name)
    await expect(page.locator('.task-item').filter({ hasText: name })).toHaveCount(1)
    expect(consoleErrors).toEqual([])
  })

  test('规划中状态只开放合法动作', async ({ page, task, consoleErrors }) => {
    await openTask(page, task)

    await expect(page.getByRole('button', { name: '生成方案' })).toBeEnabled()
    await expect(page.getByRole('button', { name: '停止运行' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '人工确认' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '开始执行' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: '删除任务' })).toBeEnabled()
    expect(consoleErrors).toEqual([])
  })

  test('聊天输入可用但不触发真实 Agent', async ({ page, task, consoleErrors }) => {
    await openTask(page, task)

    const input = page.getByRole('textbox', { name: '输入消息发送给 A' })
    await input.fill('仅验证输入状态，不发送')
    await expect(input).toHaveValue('仅验证输入状态，不发送')
    await expect(page.getByRole('button', { name: '发送' })).toBeEnabled()
    expect(consoleErrors).toEqual([])
  })

  test('移动端可以进入详情并返回列表', async ({ page, task, consoleErrors }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    await page.getByPlaceholder('搜索任务...').fill(task.name)
    const taskItem = page.locator('.task-item').filter({ hasText: task.name })
    await taskItem.click()

    await expect(page.locator('.chat-main')).toBeVisible()
    await expect(page.locator('.task-aside')).toBeHidden()
    await expect(page.locator('.scroll-buttons')).toBeHidden()
    await page.getByRole('tab', { name: /执行过程/ }).click()
    await expect(page.getByRole('complementary', { name: '执行过程与任务证据' })).toBeVisible()
    await expect(page.getByRole('region', { name: '历史消息' })).toBeHidden()
    await page.getByRole('tab', { name: /历史消息/ }).click()
    await expect(page.getByRole('region', { name: '历史消息' })).toBeVisible()
    await page.getByRole('button', { name: '返回任务列表' }).click()
    await expect(page.locator('.task-aside')).toBeVisible()
    await expect(page.locator('.chat-main')).toBeHidden()
    expect(consoleErrors).toEqual([])
  })

  test('只删除当前测试创建的任务', async ({ page, task, createdTaskIds, consoleErrors }) => {
    await openTask(page, task)
    await page.getByRole('button', { name: '删除任务' }).click()
    await expect(page.locator('.el-message-box')).toBeVisible()
    await page.locator('.el-message-box').getByRole('button', { name: '删除' }).click()
    await expect(page.locator('.chat-header h2')).toHaveCount(0)

    const response = await page.request.get(`/api/v1/tasks/${task.id}`)
    expect(response.status()).toBe(404)
    createdTaskIds.splice(createdTaskIds.indexOf(task.id), 1)
    expect(consoleErrors).toEqual([])
  })

  test('设置页和健康检查可用', async ({
    page,
    request,
    consoleErrors,
    iterationConfig: originalIterations
  }) => {
    const health = await request.get('/api/health')
    expect(health.ok()).toBeTruthy()

    const agentsResponse = await request.get('/api/v1/settings/agents')
    expect(agentsResponse.ok()).toBeTruthy()
    const agents = (await agentsResponse.json()) as ApiEnvelope<AgentConfigSnapshot[]>
    expect(agents.data.find(agent => agent.role === 'A')).toMatchObject({
      model: 'gpt-5.6-sol',
      reasoningEffort: 'xhigh',
      serviceTier: 'fast'
    })
    expect(agents.data.find(agent => agent.role === 'B')).toMatchObject({
      model: 'gpt-5.6-terra',
      reasoningEffort: 'xhigh',
      serviceTier: 'default'
    })
    expect(agents.data.find(agent => agent.role === 'C')).toMatchObject({
      model: 'gpt-5.6-terra',
      reasoningEffort: 'xhigh',
      serviceTier: 'default'
    })

    await page.goto('/settings')
    await expect(page.locator('.settings-view')).toBeVisible()
    await expect(page.getByText('健康检查')).toBeVisible()
    const iterationCard = page.locator('.box-card').filter({ hasText: '全局任务迭代次数' })
    await expect(iterationCard).toBeVisible()
    await expect(iterationCard.getByText('方案最大轮数')).toBeVisible()
    await expect(iterationCard.getByText('执行最大轮数')).toBeVisible()

    const nextIterations = {
      maxPlanIterations: originalIterations.maxPlanIterations === 6 ? 5 : 6,
      maxExecutionIterations: originalIterations.maxExecutionIterations === 4 ? 3 : 4
    }
    const iterationInputs = iterationCard.getByRole('spinbutton')
    await iterationInputs.nth(0).fill(String(nextIterations.maxPlanIterations))
    await iterationInputs.nth(1).fill(String(nextIterations.maxExecutionIterations))
    const saveResponsePromise = page.waitForResponse(
      response =>
        response.url().endsWith('/api/v1/settings/iterations') &&
        response.request().method() === 'PUT'
    )
    await iterationCard.getByRole('button', { name: '保存' }).click()
    expect((await saveResponsePromise).ok()).toBeTruthy()
    await expect(page.getByText('全局任务迭代次数已保存')).toBeVisible()

    const savedIterationResponse = await request.get('/api/v1/settings/iterations')
    const savedIterations = (
      (await savedIterationResponse.json()) as ApiEnvelope<IterationConfigSnapshot>
    ).data
    expect(savedIterations).toEqual(nextIterations)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('menuitem', { name: '任务控制台' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: '设置' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: '状态' }).first()).toBeVisible()
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    )
    expect(hasHorizontalOverflow).toBe(false)
    expect(consoleErrors).toEqual([])
  })

  test('高上限配置和任务调用监控可用', async ({ page, request, task, consoleErrors }) => {
    const limitsResponse = await request.get('/api/v1/settings/content-limits')
    expect(limitsResponse.ok()).toBeTruthy()
    const limits = (await limitsResponse.json()) as ApiEnvelope<ContentLimitSnapshot>
    expect(limits.success).toBe(true)
    for (const role of ['A', 'B', 'C'] as const) {
      expect(limits.data.agents[role].inputChars).toBeGreaterThanOrEqual(500_000)
      expect(limits.data.agents[role].outputChars).toBeGreaterThanOrEqual(500_000)
    }

    await page.goto('/settings')
    await expect(page.getByText('内容与调用限制')).toBeVisible()
    await expect(page.getByRole('columnheader', { name: '单次输入字符上限' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: '单次输出字符上限' })).toBeVisible()
    const limitsCard = page.locator('.box-card').filter({ hasText: '内容与调用限制' })
    const firstAgentInput = limitsCard.locator('input').first()
    await firstAgentInput.fill('2100000')
    const saveResponsePromise = page.waitForResponse(
      response =>
        response.url().endsWith('/api/v1/settings/content-limits') &&
        response.request().method() === 'PUT'
    )
    await limitsCard.getByRole('button', { name: '保存' }).click()
    expect((await saveResponsePromise).ok()).toBeTruthy()
    await expect(page.getByText('内容限制已保存')).toBeVisible()
    const savedLimitsResponse = await request.get('/api/v1/settings/content-limits')
    const savedLimits = (await savedLimitsResponse.json()) as ApiEnvelope<ContentLimitSnapshot>
    expect(savedLimits.data.agents.A.inputChars).toBe(2_100_000)

    const monitoringResponse = await request.get(`/api/v1/tasks/${task.id}/monitoring`)
    expect(monitoringResponse.ok()).toBeTruthy()
    const monitoring = (await monitoringResponse.json()) as ApiEnvelope<MonitoringSnapshot>
    expect(monitoring.success).toBe(true)
    expect(monitoring.data.summary).toMatchObject({
      totalInvocations: 0,
      inputChars: 0,
      outputChars: 0
    })

    await openTask(page, task)
    await page.getByRole('button', { name: '运行记录' }).click()
    await expect(page.getByText('运行与调用监控')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Agent 调用', exact: true })).toBeVisible()
    await page.getByRole('tab', { name: '调用明细' }).click()
    await expect(page.getByText('暂无 Agent 调用记录')).toBeVisible()
    expect(consoleErrors).toEqual([])
  })

  test('导入方案必须重新人工授权且不能继承无人值守授权', async ({
    request,
    createdTaskIds,
    controlHeaders
  }) => {
    const name = `e2e-import-${Date.now()}`
    const response = await request.post('/api/v1/tasks/import', {
      headers: controlHeaders,
      data: {
        task: {
          name,
          requirement: 'Imported evidence must not authorize a local write run',
          autoExecute: true,
          directExecutionRiskAccepted: true,
          verificationWaiver: {
            reason: 'Historical waiver must not authorize the importing installation'
          }
        },
        finalPlan: {
          content: 'Imported final plan',
          adoptedSuggestions: [],
          rejectedSuggestions: []
        },
        humanApproval: {
          approved: true,
          timestamp: '2026-08-12T00:00:00.000Z'
        }
      }
    })
    expect(response.ok()).toBeTruthy()
    const imported = (await response.json()) as ApiEnvelope<{ id: string | number }>
    const taskId = String(imported.data.id)
    createdTaskIds.push(taskId)

    const taskResponse = await request.get(`/api/v1/tasks/${taskId}`)
    expect(taskResponse.ok()).toBeTruthy()
    const taskBody = (await taskResponse.json()) as ApiEnvelope<{
      status: string
      autoExecute: boolean
      humanApproval: unknown
      verificationWaiver: unknown
    }>
    expect(taskBody.data).toMatchObject({
      status: 'plan_ready',
      autoExecute: false,
      humanApproval: null,
      verificationWaiver: null
    })
  })
})
