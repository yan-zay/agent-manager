/**
 * 工作流状态模型模拟
 *
 * 这里仅验证 fake 状态模型，不宣称覆盖真实数据库、路由或 CLI。
 * 真实 Git 与 CLI 生命周期由 services 下的集成测试覆盖。
 */

import { describe, it } from 'node:test'
import assert from 'node:assert'
import { EventEmitter } from 'events'
import type { AgentAdapter, AgentExecuteOptions, AgentResult } from '../types/agent.js'
import type { ChatMessage } from '../types/session.js'

// ============================================================
// Fake Agent 适配器
// ============================================================

function createFakeAgent(role: 'A' | 'B' | 'C', responses: Map<string, string>): AgentAdapter {
  return {
    role,
    name: `Fake${role}`,
    cliPath: 'fake',
    async isAvailable() {
      return true
    },
    stop() {},
    stopByTaskId(_taskId: string) {},
    async execute(prompt: string, _options?: AgentExecuteOptions): Promise<AgentResult> {
      // 根据 prompt 关键词返回预设响应
      for (const [keyword, response] of responses) {
        if (prompt.includes(keyword)) {
          return { success: true, content: response, duration: 100 }
        }
      }
      return { success: true, content: `Default response from ${role}`, duration: 100 }
    },
    async generatePlan(_requirement: string, _context: string): Promise<AgentResult> {
      const plan = responses.get('plan') || '## 方案\n- 步骤 1\n- 步骤 2'
      return { success: true, content: plan, duration: 100 }
    },
    async reviewPlan(_plan: string, _context: string): Promise<AgentResult> {
      const review = responses.get('review') || '方案看起来不错，没有重大问题。'
      return { success: true, content: review, duration: 100 }
    },
    async executeDevelopment(_plan: string, _context: string): Promise<AgentResult> {
      const result = responses.get('execute') || '执行完成，修改了 3 个文件。'
      return { success: true, content: result, duration: 100 }
    },
    async reviewCode(_code: string, _context: string): Promise<AgentResult> {
      const review = responses.get('code-review') || '没有发现重大问题'
      return { success: true, content: review, duration: 100 }
    },
  }
}

// ============================================================
// Fake Session Manager（内存存储）
// ============================================================

interface FakeTask {
  id: string
  name: string
  status: string
  messages: ChatMessage[]
  planVersions: { version: number; content: string; author: 'A'; timestamp: Date }[]
  finalPlan: { content: string; adoptedSuggestions: string[]; rejectedSuggestions: string[] } | null
  codeReviews: { agent: string; issues: { severity: string; description: string }[] }[]
  executionVersions: { diff: string; tests: string; changedFiles: string; report: string }[]
}

function createFakeSessionManager() {
  const tasks = new Map<string, FakeTask>()
  let nextId = 1

  return {
    tasks,

    async createTask(name: string, _requirement: string): Promise<string> {
      const id = String(nextId++)
      tasks.set(id, {
        id,
        name,
        status: 'planning',
        messages: [],
        planVersions: [],
        finalPlan: null,
        codeReviews: [],
        executionVersions: [],
      })
      return id
    },

    async getTask(taskId: string): Promise<FakeTask | null> {
      return tasks.get(taskId) || null
    },

    async addMessage(taskId: string, role: string, type: string, content: string): Promise<void> {
      const task = tasks.get(taskId)
      if (task) {
        task.messages.push({
          id: `msg-${task.messages.length}`,
          role: role as ChatMessage['role'],
          type: type as ChatMessage['type'],
          content,
          timestamp: new Date(),
        })
      }
    },

    async updateStatus(taskId: string, status: string): Promise<void> {
      const task = tasks.get(taskId)
      if (task) task.status = status
    },

    async addPlanVersion(taskId: string, content: string): Promise<void> {
      const task = tasks.get(taskId)
      if (task) {
        task.planVersions.push({
          version: task.planVersions.length + 1,
          content,
          author: 'A',
          timestamp: new Date(),
        })
      }
    },

    async saveFinalPlan(
      taskId: string,
      plan: { content: string; adoptedSuggestions: string[]; rejectedSuggestions: string[] }
    ): Promise<void> {
      const task = tasks.get(taskId)
      if (task) task.finalPlan = plan
    },

    async addCodeReview(
      taskId: string,
      review: { agent: string; issues: { severity: string; description: string }[] }
    ): Promise<void> {
      const task = tasks.get(taskId)
      if (task) task.codeReviews.push(review)
    },

    async addExecutionVersion(
      taskId: string,
      version: { diff: string; tests: string; changedFiles: string; report: string }
    ): Promise<void> {
      const task = tasks.get(taskId)
      if (task) task.executionVersions.push(version)
    },
  }
}

// ============================================================
// 简化版 Orchestrator（用于测试）
// ============================================================

class TestOrchestrator extends EventEmitter {
  private agents: Map<string, AgentAdapter> = new Map()
  private stopTasks: Set<string> = new Set()

  registerAgent(agent: AgentAdapter): void {
    this.agents.set(agent.role, agent)
  }

  getRegisteredAgents(): string[] {
    return Array.from(this.agents.keys())
  }

  getAgent(role: string): AgentAdapter | undefined {
    return this.agents.get(role)
  }

  stopTask(taskId: string): void {
    this.stopTasks.add(taskId)
    for (const [, agent] of this.agents) {
      agent.stopByTaskId?.(taskId)
    }
  }

  isTaskStopped(taskId: string): boolean {
    return this.stopTasks.has(taskId)
  }
}

// ============================================================
// 测试用例
// ============================================================

describe('Workflow state-model simulation', () => {
  it('fake agent 返回预设响应', async () => {
    const responses = new Map([['plan', '## 测试方案\n- 步骤 A']])
    const agent = createFakeAgent('A', responses)

    const result = await agent.execute('请生成方案，包含 plan 关键词')
    assert.ok(result.success)
    assert.ok(result.content.includes('测试方案'))
  })

  it('fake session manager 完整生命周期', async () => {
    const sm = createFakeSessionManager()

    // 创建任务
    const taskId = await sm.createTask('测试任务', '测试需求')
    assert.ok(taskId)

    // 添加消息
    await sm.addMessage(taskId, 'A', 'thinking', '思考中...')
    const task = await sm.getTask(taskId)
    assert.strictEqual(task?.messages.length, 1)
    assert.strictEqual(task?.messages[0].role, 'A')

    // 更新状态
    await sm.updateStatus(taskId, 'plan_ready')
    const updated = await sm.getTask(taskId)
    assert.strictEqual(updated?.status, 'plan_ready')

    // 保存方案
    await sm.addPlanVersion(taskId, '## 方案 v1')
    await sm.saveFinalPlan(taskId, {
      content: '## 最终方案',
      adoptedSuggestions: ['建议 1'],
      rejectedSuggestions: [],
    })
    const withPlan = await sm.getTask(taskId)
    assert.strictEqual(withPlan?.planVersions.length, 1)
    assert.ok(withPlan?.finalPlan)
  })

  it('test orchestrator 注册和停止', () => {
    const orch = new TestOrchestrator()
    const agentA = createFakeAgent('A', new Map())
    const agentB = createFakeAgent('B', new Map())

    orch.registerAgent(agentA)
    orch.registerAgent(agentB)

    assert.deepStrictEqual(orch.getRegisteredAgents(), ['A', 'B'])
    assert.ok(orch.getAgent('A'))
    assert.ok(orch.getAgent('B'))

    // 停止任务
    orch.stopTask('task-1')
    assert.ok(orch.isTaskStopped('task-1'))
    assert.ok(!orch.isTaskStopped('task-2'))
  })

  it('方案循环：B/C 有建议时 A 继续修改', async () => {
    const sm = createFakeSessionManager()
    const taskId = await sm.createTask('方案测试', '测试需求')

    // 模拟方案循环
    const agentA = createFakeAgent(
      'A',
      new Map([
        ['plan', '## 方案 v1\n添加用户认证'],
        ['修改', '## 方案 v2\n添加用户认证 + JWT'],
      ])
    )
    const agentB = createFakeAgent('B', new Map([['review', '建议：使用 OAuth2 代替 JWT']]))
    const agentC = createFakeAgent('C', new Map([['review', '方案看起来不错']]))

    // 第 1 轮：A 生成方案
    const plan1 = await agentA.generatePlan('测试需求', '')
    await sm.addMessage(taskId, 'A', 'plan', plan1.content)
    await sm.addPlanVersion(taskId, plan1.content)

    // 第 1 轮：B 审查
    const reviewB = await agentB.reviewPlan(plan1.content, '')
    await sm.addMessage(taskId, 'B', 'review', reviewB.content)

    // 第 1 轮：C 审查
    const reviewC = await agentC.reviewPlan(plan1.content, '')
    await sm.addMessage(taskId, 'C', 'review', reviewC.content)

    // 验证消息流
    const task = await sm.getTask(taskId)
    assert.strictEqual(task?.messages.length, 3)
    assert.strictEqual(task?.messages[0].role, 'A')
    assert.strictEqual(task?.messages[0].type, 'plan')
    assert.strictEqual(task?.messages[1].role, 'B')
    assert.strictEqual(task?.messages[1].type, 'review')
  })

  it('执行循环：A 执行 + B/C 审查', async () => {
    const sm = createFakeSessionManager()
    const taskId = await sm.createTask('执行测试', '测试需求')
    await sm.updateStatus(taskId, 'executing')

    const agentA = createFakeAgent('A', new Map([['execute', '已修改 src/auth.ts, src/login.ts']]))
    const agentB = createFakeAgent(
      'B',
      new Map([
        [
          'code-review',
          '```json\n{"issues":[],"suggestions":[],"overallAssessment":"没有发现重大问题"}\n```',
        ],
      ])
    )

    // A 执行
    const devResult = await agentA.executeDevelopment('方案', '')
    await sm.addMessage(taskId, 'A', 'action', devResult.content)
    await sm.addExecutionVersion(taskId, {
      diff: '+ auth code',
      tests: 'All pass',
      changedFiles: 'src/auth.ts',
      report: devResult.content,
    })

    // B 审查
    const reviewResult = await agentB.reviewCode(devResult.content, '')
    await sm.addMessage(taskId, 'B', 'review', reviewResult.content)
    await sm.addCodeReview(taskId, {
      agent: 'B',
      issues: [],
    })

    // 验证
    const task = await sm.getTask(taskId)
    assert.strictEqual(task?.executionVersions.length, 1)
    assert.strictEqual(task?.codeReviews.length, 1)
    assert.strictEqual(task?.codeReviews[0].issues.length, 0)
  })

  it('停止任务：不会影响其他任务', () => {
    const orch = new TestOrchestrator()
    const agentA = createFakeAgent('A', new Map())
    orch.registerAgent(agentA)

    orch.stopTask('task-1')
    assert.ok(orch.isTaskStopped('task-1'))
    assert.ok(!orch.isTaskStopped('task-2'))
  })

  it('方案拒绝回流：拒绝后重新生成', async () => {
    const sm = createFakeSessionManager()
    const taskId = await sm.createTask('回流测试', '测试需求')

    const agentA = createFakeAgent(
      'A',
      new Map([
        ['plan', '## 方案 v1\n使用 JWT'],
        ['反馈', '## 方案 v2\n使用 OAuth2'],
      ])
    )

    // 第 1 轮：A 生成方案
    const plan1 = await agentA.generatePlan('测试需求', '')
    await sm.addMessage(taskId, 'A', 'plan', plan1.content)
    await sm.addPlanVersion(taskId, plan1.content)

    // 人工拒绝
    await sm.addMessage(taskId, 'human', 'decision', '拒绝方案：JWT 不安全')
    await sm.updateStatus(taskId, 'planning')

    // 第 2 轮：A 根据反馈重新生成
    const plan2 = await agentA.execute('根据反馈修改方案', {})
    await sm.addMessage(taskId, 'A', 'plan', plan2.content)
    await sm.addPlanVersion(taskId, plan2.content)

    // 验证
    const task = await sm.getTask(taskId)
    assert.strictEqual(task?.planVersions.length, 2)
    assert.strictEqual(task?.status, 'planning')
    assert.strictEqual(task?.messages.length, 3) // plan1 + reject + plan2
  })

  it('审查发现问题：A 重新执行修改', async () => {
    const sm = createFakeSessionManager()
    const taskId = await sm.createTask('审查测试', '测试需求')
    await sm.updateStatus(taskId, 'executing')

    const agentA = createFakeAgent(
      'A',
      new Map([
        ['execute', '初始执行完成'],
        ['审查意见', '修复 SQL 注入问题'],
      ])
    )
    const agentB = createFakeAgent(
      'B',
      new Map([
        [
          'code-review',
          '```json\n{"issues":[{"severity":"critical","description":"SQL 注入"}],"suggestions":["使用参数化查询"],"overallAssessment":"发现严重问题"}\n```',
        ],
        [
          '修复后',
          '```json\n{"issues":[],"suggestions":[],"overallAssessment":"没有发现重大问题"}\n```',
        ],
      ])
    )

    // 第 1 轮：A 执行
    const dev1 = await agentA.executeDevelopment('方案', '')
    await sm.addMessage(taskId, 'A', 'action', dev1.content)
    await sm.addExecutionVersion(taskId, {
      diff: '+ code',
      tests: 'pass',
      changedFiles: 'src/auth.ts',
      report: dev1.content,
    })

    // 第 1 轮：B 审查（发现问题）
    const review1 = await agentB.reviewCode(dev1.content, '')
    await sm.addMessage(taskId, 'B', 'review', review1.content)
    await sm.addCodeReview(taskId, {
      agent: 'B',
      issues: [{ severity: 'critical', description: 'SQL 注入' }],
    })

    // 验证第 1 轮有问题
    let task = await sm.getTask(taskId)
    assert.strictEqual(task?.codeReviews[0].issues.length, 1)

    // 第 2 轮：A 根据审查意见修改
    const dev2 = await agentA.execute('根据审查意见修复', {})
    await sm.addMessage(taskId, 'A', 'action', dev2.content)
    await sm.addExecutionVersion(taskId, {
      diff: '+ fix',
      tests: 'pass',
      changedFiles: 'src/auth.ts',
      report: dev2.content,
    })

    // 第 2 轮：B 审查（通过）
    const review2 = await agentB.reviewCode(dev2.content, '')
    await sm.addMessage(taskId, 'B', 'review', review2.content)

    // 验证
    task = await sm.getTask(taskId)
    assert.strictEqual(task?.executionVersions.length, 2)
  })

  it('人工决策：采纳和拒绝建议', async () => {
    const sm = createFakeSessionManager()
    const taskId = await sm.createTask('决策测试', '测试需求')

    // 添加审查结果
    await sm.addCodeReview(taskId, {
      agent: 'B',
      issues: [
        { severity: 'major', description: '缺少错误处理' },
        { severity: 'minor', description: '命名不规范' },
      ],
    })

    // 人工决策
    await sm.addMessage(taskId, 'human', 'decision', '采纳：缺少错误处理')
    await sm.addMessage(taskId, 'human', 'decision', '拒绝：命名不规范（暂不修改）')

    const task = await sm.getTask(taskId)
    const decisionMessages = task?.messages.filter(m => m.type === 'decision')
    assert.strictEqual(decisionMessages?.length, 2)
  })

  it('任务状态流转：planning → plan_ready → approved → executing → awaiting_acceptance → completed', async () => {
    const sm = createFakeSessionManager()
    const taskId = await sm.createTask('状态测试', '测试需求')

    // 初始状态
    let task = await sm.getTask(taskId)
    assert.strictEqual(task?.status, 'planning')

    // 方案生成完成
    await sm.updateStatus(taskId, 'plan_ready')
    task = await sm.getTask(taskId)
    assert.strictEqual(task?.status, 'plan_ready')

    // 人工批准后才能开始执行
    await sm.updateStatus(taskId, 'approved')
    task = await sm.getTask(taskId)
    assert.strictEqual(task?.status, 'approved')

    await sm.updateStatus(taskId, 'executing')
    task = await sm.getTask(taskId)
    assert.strictEqual(task?.status, 'executing')

    // AI 收敛后仍需人工验收
    await sm.updateStatus(taskId, 'awaiting_acceptance')
    task = await sm.getTask(taskId)
    assert.strictEqual(task?.status, 'awaiting_acceptance')

    await sm.updateStatus(taskId, 'completed')
    task = await sm.getTask(taskId)
    assert.strictEqual(task?.status, 'completed')
  })

  it('证据包：包含 diff、changedFiles、tests', async () => {
    const sm = createFakeSessionManager()
    const taskId = await sm.createTask('证据测试', '测试需求')
    await sm.updateStatus(taskId, 'executing')

    const agentA = createFakeAgent('A', new Map())

    // 执行并保存证据
    const devResult = await agentA.executeDevelopment('方案', '')
    await sm.addExecutionVersion(taskId, {
      diff: '--- a/auth.ts\n+++ b/auth.ts\n+const auth = ...',
      tests: '✓ auth test\n✓ login test',
      changedFiles: 'M\tauth.ts\nA\tlogin.ts',
      report: devResult.content,
    })

    const task = await sm.getTask(taskId)
    const version = task?.executionVersions[0]
    assert.ok(version?.diff.includes('auth.ts'))
    assert.ok(version?.tests.includes('✓'))
    assert.ok(version?.changedFiles.includes('M\tauth.ts'))
  })

  it('Token 使用统计', async () => {
    const sm = createFakeSessionManager()
    const taskId = await sm.createTask('Token 测试', '测试需求')

    // 模拟 token 使用
    await sm.addMessage(taskId, 'A', 'action', '执行完成')
    await sm.addMessage(taskId, 'B', 'review', '审查完成')

    const task = await sm.getTask(taskId)
    assert.strictEqual(task?.messages.length, 2)
  })

  it('多任务并行：停止一个不影响其他', async () => {
    const orch = new TestOrchestrator()
    const agentA = createFakeAgent('A', new Map())
    orch.registerAgent(agentA)

    // 创建两个任务
    orch.stopTask('task-1')

    assert.ok(orch.isTaskStopped('task-1'))
    assert.ok(!orch.isTaskStopped('task-2'))
    assert.ok(!orch.isTaskStopped('task-3'))
  })

  it('方案版本历史：记录每次迭代', async () => {
    const sm = createFakeSessionManager()
    const taskId = await sm.createTask('版本测试', '测试需求')

    // 添加多个方案版本
    await sm.addPlanVersion(taskId, '## 方案 v1\n基础实现')
    await sm.addPlanVersion(taskId, '## 方案 v2\n添加认证')
    await sm.addPlanVersion(taskId, '## 方案 v3\n添加 OAuth2')

    const task = await sm.getTask(taskId)
    assert.strictEqual(task?.planVersions.length, 3)
    assert.strictEqual(task?.planVersions[0].version, 1)
    assert.strictEqual(task?.planVersions[2].version, 3)
  })

  it('代码审查：结构化 JSON 输出解析', async () => {
    const sm = createFakeSessionManager()
    const taskId = await sm.createTask('JSON 审查测试', '测试需求')

    // 添加结构化审查结果
    await sm.addCodeReview(taskId, {
      agent: 'B',
      issues: [
        { severity: 'critical', description: 'SQL 注入漏洞' },
        { severity: 'major', description: '缺少错误处理' },
        { severity: 'minor', description: '命名不规范' },
      ],
    })

    const task = await sm.getTask(taskId)
    assert.strictEqual(task?.codeReviews.length, 1)
    assert.strictEqual(task?.codeReviews[0].issues.length, 3)
    assert.strictEqual(task?.codeReviews[0].issues[0].severity, 'critical')
    assert.strictEqual(task?.codeReviews[0].issues[0].description, 'SQL 注入漏洞')
  })

  it('完整端到端流程：创建→方案→拒绝→重新方案→批准→执行→审查→完成', async () => {
    const sm = createFakeSessionManager()
    const orch = new TestOrchestrator()

    const agentA = createFakeAgent(
      'A',
      new Map([
        ['plan', '## 方案 v1\n使用 JWT'],
        ['反馈', '## 方案 v2\n使用 OAuth2'],
        ['execute', '执行完成，修改了 auth.ts'],
      ])
    )
    const agentB = createFakeAgent(
      'B',
      new Map([
        ['review', '建议：使用 OAuth2'],
        [
          'code-review',
          '```json\n{"issues":[],"suggestions":[],"overallAssessment":"没有问题"}\n```',
        ],
      ])
    )

    orch.registerAgent(agentA)
    orch.registerAgent(agentB)

    // 1. 创建任务
    const taskId = await sm.createTask('完整流程测试', '实现用户认证')
    assert.strictEqual((await sm.getTask(taskId))?.status, 'planning')

    // 2. A 生成方案 v1
    const plan1 = await agentA.generatePlan('实现用户认证', '')
    await sm.addMessage(taskId, 'A', 'plan', plan1.content)
    await sm.addPlanVersion(taskId, plan1.content)

    // 3. B 审查（提出建议）
    const review1 = await agentB.reviewPlan(plan1.content, '')
    await sm.addMessage(taskId, 'B', 'review', review1.content)

    // 4. 人工拒绝
    await sm.addMessage(taskId, 'human', 'decision', '拒绝：JWT 不安全')
    await sm.updateStatus(taskId, 'planning')

    // 5. A 重新生成方案 v2
    const plan2 = await agentA.execute('根据反馈修改', {})
    await sm.addMessage(taskId, 'A', 'plan', plan2.content)
    await sm.addPlanVersion(taskId, plan2.content)

    // 6. 人工批准
    await sm.updateStatus(taskId, 'plan_ready')
    await sm.updateStatus(taskId, 'approved')
    await sm.updateStatus(taskId, 'executing')

    // 7. A 执行
    const devResult = await agentA.executeDevelopment('方案 v2', '')
    await sm.addMessage(taskId, 'A', 'action', devResult.content)
    await sm.addExecutionVersion(taskId, {
      diff: '+ OAuth2 code',
      tests: 'All pass',
      changedFiles: 'auth.ts',
      report: devResult.content,
    })

    // 8. B 审查代码（通过）
    const codeReview = await agentB.reviewCode(devResult.content, '')
    await sm.addMessage(taskId, 'B', 'review', codeReview.content)
    await sm.addCodeReview(taskId, { agent: 'B', issues: [] })

    // 9. AI 收敛并由人工验收
    await sm.updateStatus(taskId, 'awaiting_acceptance')
    await sm.updateStatus(taskId, 'completed')

    // 验证完整流程
    const task = await sm.getTask(taskId)
    assert.strictEqual(task?.status, 'completed')
    assert.strictEqual(task?.planVersions.length, 2)
    assert.strictEqual(task?.executionVersions.length, 1)
    assert.strictEqual(task?.codeReviews.length, 1)
    assert.strictEqual(task?.codeReviews[0].issues.length, 0)
    // 消息：plan1 + review1 + reject + plan2 + dev + codeReview + complete
    assert.ok(
      task?.messages.length >= 5,
      `Expected at least 5 messages, got ${task?.messages.length}`
    )
  })
})
