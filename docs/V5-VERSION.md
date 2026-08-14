# AI-Factory Manager V5.5 — AI 开发控制台

**日期**：2026-07-14
**定位**：AI 开发控制平面 / AI Development Control Plane — 把多模型协作的计划、审查、执行、证据、人工决策、分支隔离、验证、回滚统一管起来。

---

## 1. 版本概述

V5 将系统从"GitHub Issue 驱动的工作流"转变为"AI 开发控制台"。核心是 A/B/C 三个可切换 Provider 和模型的协作角色，通过严格分支隔离 + 方案/执行双循环 + 人工决策点完成开发任务。当前新库默认由 Codex 承担三个角色：A 使用 `gpt-5.6-sol` / `xhigh` / `fast`，B/C 使用 `gpt-5.6-terra` / `xhigh` / `default`；Claude Code、CodeWhale 等仍可在全局或任务级配置中切换使用。

V5.5 的重点是**把控制面做可靠**：完整进程生命周期、原子状态转换、持久化人工暂停、fail-closed 验证、可追溯证据、配置继承和隔离 E2E。

---

## 2. 任务状态机

```
planning → plan_ready → approved → executing → reviewing → awaiting_acceptance → completed
                ↓                        ↓            ↓
              failed                   failed       failed → retry (继续/回滚后/干净)
```

| 状态 | 含义 | 触发 |
|------|------|------|
| `planning` | 方案规划（待生成或生成中） | 任务创建后 |
| `plan_ready` | 方案待确认 | A 输出最终方案 |
| `approved` | 方案已批准 | 人工确认通过 |
| `executing` | 执行中 | /execute |
| `reviewing` | 等待人工决策 | 审查发现问题 + 非自动执行 |
| `awaiting_acceptance` | AI 已收敛，待人工验收 | 所有审查通过 |
| `completed` | 人工验收通过 | /complete |
| `failed` | 执行/方案失败 | A 连续失败 OR 未收敛 OR 异常 |
| `cancelled` | 已取消 | /stop |

---

## 3. 严格分支模式

### 执行流程

```
1. 运行租约检查 → 同一任务及同一规范化 projectPath 只允许一个活跃任务
2. Git 仓库验证 → 非 Git 仓库直接阻止执行
3. 切到用户选择的 base branch → 记录 baseCommit
4. 脏状态检查 → 未提交变更阻止执行
5. 创建 ai-task/{taskId} 分支 → 从 baseCommit 创建
6. A 执行开发 → B/C 审查 → 验证命令 → 循环
7. 收敛 → awaiting_acceptance（不自动合并！）
```

### Git 操作安全

- 全部使用 `execFileSync('git', args)` — 不使用 shell 字符串拼接
- commit/rollback 前校验当前分支为 `ai-task/{taskId}`
- 环境变量：`GIT_TERMINAL_PROMPT=0`, `GIT_PAGER=cat`, `windowsHide: true`
- 相关文件：`backend/src/services/git-service.ts`

---

## 4. 架构

```
backend/
  src/
    index.ts
    config.ts / db.ts / migrate.ts
    routes/
      tasks.ts          # 任务 CRUD + 操作 API（18 个端点）
      workspace.ts       # 工作区 + 验证配置 API
      settings.ts        # 设置 + 健康检查 + 统计 API
    services/
      session/
        session-manager.ts     # 会话管理（JSON 原子更新、并发锁）
        agent-orchestrator.ts  # Agent 编排（方案循环、执行循环、验证触发）
      agent/
        base-adapter.ts        # Agent 基类（execFileSync、重试、进程跟踪）
        claude-code-adapter.ts / codex-adapter.ts / codewhale-adapter.ts
        provider-registry.ts   # Provider 注册表
      git-service.ts           # 严格分支 Git 操作
    types/
      session.ts    # TaskStatus 9 状态、TaskAgentConfig、CodeIssue(含 decision/comment/decidedAt)
      agent.ts      # AgentAdapter(含 cliPath)、AgentResult、AgentConfig
    schema/
      04-tasks-table.sql / 07-settings-table.sql / 08-task-runs-table.sql / 09-verification-profiles.sql

frontend/
  src/
    views/
      TaskConsoleView.vue      # 主控制台（retry/commit/rollback 全处理）
      SettingsView.vue         # 设置（Agent 配置 + 健康检查 + 统计）
    components/
      TaskHeader.vue           # 状态标签 + 操作按钮（3 种重试、commit、rollback）
      ReviewPanel.vue          # 审查面板（决策状态 + comment + 统计栏）
      AgentConfigPanel.vue     # 任务级 Agent 配置
      RunDetailDialog.vue      # 运行记录详情（时间线+卡片）
      TaskList / MessageList / ChatInput / CreateTaskDialog / ApproveDialog
      TaskTimeline / PlanDiff / TokenCostTrend
    composables/
      useTaskApi.ts            # 17 个 API 方法（统一错误处理）
      useTaskWebSocket.ts      # WebSocket 实时推送
      useApi.ts                # 通用 API（含 health/stats）
    types/
      task.ts                  # 与后端 session.ts 对齐
    utils/
      status.ts / format.ts
```

---

## 5. 数据库 Schema

### tasks 表（核心）
```sql
CREATE TABLE tasks (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  requirement TEXT NOT NULL,
  status ENUM('planning','plan_ready','approved','executing','reviewing','awaiting_acceptance','completed','failed','cancelled'),
  base_commit VARCHAR(40),       -- V5.4: 严格分支基准 commit
  branch VARCHAR(100),
  project_path VARCHAR(500),
  messages JSON,                 -- ChatMessage[]
  plan_versions JSON,            -- PlanVersion[]
  final_plan JSON,               -- FinalPlan
  execution_versions JSON,       -- ExecutionVersion[]（含 changedFiles/testCommand/failureLog）
  code_reviews JSON,             -- CodeReview[]（含 decision/comment/decidedAt）
  agent_config JSON,             -- TaskAgentConfig[]（含 cliPath/model）
  token_usage JSON,              -- TokenUsage[]
  ...
);
```

### task_runs 表
```sql
CREATE TABLE task_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  run_type ENUM('plan', 'execute') NOT NULL,
  status ENUM('running', 'paused', 'completed', 'failed', 'cancelled'),
  agent_role ENUM('A', 'B', 'C'),
  result JSON,                   -- { iterations, converged, paused, reason }
  error_message TEXT,
  ...
);
```

### verification_profiles 表（V5.4 新增）
```sql
CREATE TABLE verification_profiles (
  project_path VARCHAR(500) PRIMARY KEY,
  commands JSON NOT NULL          -- [{ name, command, required, timeout }]
);
```

---

## 6. API V1 端点（29 个，另有 `/api/health`）

| 端点 | 用途 |
|------|------|
| `GET/POST /tasks` | 列表/创建 |
| `GET/DELETE /tasks/:id` | 详情/删除 |
| `POST /tasks/:id/plan` | 生成方案 |
| `POST /tasks/:id/approve` | 人工确认 |
| `POST /tasks/:id/execute` | 开始执行（含 failed 重试） |
| `POST /tasks/:id/complete` | 人工验收（awaiting_acceptance → completed） |
| `POST /tasks/:id/stop` | 停止 |
| `POST /tasks/:id/chat` | 与 A 对话 |
| `POST /tasks/:id/review-decision` | 审查决策（adopted/rejected/deferred） |
| `POST /tasks/:id/commit` | 提交任务分支 |
| `POST /tasks/:id/rollback` | 回滚到 baseCommit |
| `PUT /tasks/:id/agent-config` | 任务级 Agent 配置 |
| `GET /tasks/:id/runs` | 运行实例列表 |
| `GET /tasks/:id/logs` | 任务日志 |
| `GET /tasks/:id/export` `POST /tasks/import` | 导入导出 |
| `GET /workspace/projects` `/branches` `/validate` `/verification` | 工作区 |
| `PUT /workspace/verification` | 更新验证配置 |
| `GET /settings/status` `/agents` `/agents/health` `/stats` | 设置 |

---

## 7. 当前质量基线

| 指标 | 值 |
|------|----|
| 后端测试 | 163 passed |
| 前端测试 | 59 passed |
| 后端 build | ✅ |
| 前端 build | ✅ |
| Lint | 0 errors |
| E2E (isolated) | 7/7 passed |

---

## 8. 后续规划

### P0 — 可靠性
- [x] Agent 任务级停止和完整子进程树清理
- [x] 原子状态转换、同任务/同项目运行租约和启动恢复
- [x] 人工审查持久化暂停与恢复门禁
- [x] 专用 `*_e2e` 数据库和唯一夹具的隔离浏览器 E2E
- [x] 文档与实际状态机对齐

### P1 — 闭环
- [ ] Run Detail 页面增强（diff 查看、测试输出展开、按轮次过滤）
- [ ] 采纳项追踪验证（A 是否真的修了 adopted issues）
- [ ] 项目级 Verification Profile 前端配置 UI
- [ ] 失败通知（桌面通知/声音提示）
- [ ] 一次性 Git 仓库中的真 A/B/C smoke（人工触发并限制费用）

### P2 — 生态
- [ ] 多项目仪表板
- [ ] 审批策略引擎（按严重性自动处理）
- [ ] i18n 国际化
- [ ] 任务模板
- [ ] 可选 worktree 模式（只为同项目并行或高风险自动执行）

---

## 9. V5.5 变更记录

### 控制面可靠性
- Agent Adapter 按任务缓存并可停止；Windows/Unix 都终止完整子进程树
- 所有关键状态使用条件转换，取消/完成不会被迟到异常覆盖
- 同任务和同项目使用进程内运行租约，预留发生在任何异步回滚或 DB 等待之前
- `reviewing` 对应 durable `paused` run；`deferred` 和未决 issue 都阻止恢复
- 启动迁移 fail-closed，并恢复服务退出遗留的 running run

### 证据与验证
- 以 `baseCommit` 提取已提交、未提交和未跟踪文件证据
- 保存 base/head commit、runId、未跟踪文件和结构化 verification results
- 验证命令按 argv 异步串行执行并拒绝 shell 运算符；停止任务会终止验证进程树；配置读取失败作为 required gate 失败
- reviewer 全部禁用、跳过或失败时不能收敛
- reviewer 代码审查必须是通过字段校验的结构化 JSON；无效格式按失败处理，禁止关键词猜测造成误收敛

### 配置与测试
- 任务配置默认继承全局配置，只有显式覆盖才创建任务 Adapter
- 支持模型配置和用户显式触发的真实推理探测
- B/C 在只读沙箱中使用工具审查实际代码
- Codex 使用 JSONL/ephemeral 契约并记录精确 Token；Claude 只读审查不持久化会话
- BIGINT ID 在数据库、API 和前端全链路使用字符串
- 浏览器 E2E 使用专用端口、专用 `_e2e` 数据库、唯一夹具和精确清理

## 10. V5.4 变更记录

### 新增功能
- 严格分支模式（git-service.ts、baseCommit、commit/rollback API、并发锁）
- `awaiting_acceptance` 状态（AI 收敛 → 人工验收 → completed）
- Verification Profile（DB 表 + API + 自动检测 + orchestrator 集成）
- Run Detail 页面（RunDetailDialog.vue）
- 三种重试语义（继续修复 / 回滚后重试 / 干净重试）
- 任务级 Agent 配置 UI（AgentConfigPanel.vue）
- Agent 健康检查 UI（SettingsView CLI 可执行状态 + 显式推理认证 + 统计）
- 审查质量面板（采纳/拒绝/稍后/待决策计数）

### 可靠性修复
- git 操作全部改用 execFileSync 防注入
- commit/rollback 前校验当前分支
- A 执行失败不进入 B/C 审查（连续 2 次中止）
- 审查失败不算"无问题收敛"（区分 success/failed/skipped）
- 方案循环失败标记 failed（非 planning）
- 异常执行失败自动落 failed
- 重试后 UI 自动刷新
- Chat 失败有错误消息反馈
- WebSocket 断开提示不挡操作按钮

### Agent 配置生命周期补全
- 方案审查阶段 → 使用 getAgentForTask（非全局 this.agents）
- A 决策阶段 → 使用 getAgentForTask
- B/C 执行审查 → 使用 getAgentForTask（含 provider/model 覆盖）

### 类型同步
- 前端 ExecutionVersion 补 changedFiles/testCommand/failureLog
- 前端 CodeIssue 补 decision/comment/decidedAt
- 前端 AgentConfig 补 cliPath/model
- 前端 TaskSession 补 baseCommit
- 前端 TaskStatus 补 approved/awaiting_acceptance/failed
