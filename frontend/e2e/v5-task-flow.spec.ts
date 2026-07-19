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
  summary: { totalInvocations: number; inputChars: number; outputChars: number }
}

interface Fixtures {
  consoleErrors: string[]
  createdTaskIds: string[]
  task: TaskFixture
}

const test = base.extend<Fixtures>({
  consoleErrors: async ({ page }, use) => {
    const errors: string[] = []
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text())
    })

    await use(errors)
    expect(errors, '页面不应产生 console.error').toEqual([])
  },

  createdTaskIds: async ({ request }, use) => {
    const taskIds: string[] = []
    await use(taskIds)

    for (const taskId of taskIds) {
      const response = await request.delete(`/api/v1/tasks/${taskId}`)
      expect([200, 404]).toContain(response.status())
    }
  },

  task: async ({ request, createdTaskIds }, use, testInfo) => {
    const suffix = `${Date.now()}-${testInfo.parallelIndex}-${testInfo.retry}`
    const name = `e2e-task-${suffix}`
    const requirement = `E2E isolated fixture ${suffix}`
    const response = await request.post('/api/v1/tasks', {
      data: { name, requirement },
    })

    expect(response.ok()).toBeTruthy()
    const body = (await response.json()) as ApiEnvelope<{ id: string | number }>
    expect(body.success).toBe(true)

    const task = { id: String(body.data.id), name, requirement }
    createdTaskIds.push(task.id)
    await use(task)
  },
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

    const body = (await response.json()) as ApiEnvelope<{ id: string | number }>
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

  test('设置页和健康检查可用', async ({ page, request, consoleErrors }) => {
    const health = await request.get('/api/health')
    expect(health.ok()).toBeTruthy()

    await page.goto('/settings')
    await expect(page.locator('.settings-view')).toBeVisible()
    await expect(page.getByText('健康检查')).toBeVisible()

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
      outputChars: 0,
    })

    await openTask(page, task)
    await page.getByRole('button', { name: '运行记录' }).click()
    await expect(page.getByText('运行与调用监控')).toBeVisible()
    await expect(page.getByText('Agent 调用', { exact: true })).toBeVisible()
    await page.getByRole('tab', { name: '调用明细' }).click()
    await expect(page.getByText('暂无 Agent 调用记录')).toBeVisible()
    expect(consoleErrors).toEqual([])
  })
})
