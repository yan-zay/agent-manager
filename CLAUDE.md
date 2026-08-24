# CLAUDE.md

本文件为在本仓库中工作的 Agent 提供详细设计指导。产品目标、优先级、阶段门禁和 no-go 以 [产品与工程路线图](docs/PRODUCT-ROADMAP.md) 为准；工程证据与尚待外部实证项见 [P0 验收报告](docs/P0-ACCEPTANCE-REPORT.md)、[P1 验收报告](docs/P1-ACCEPTANCE-REPORT.md)和[长期目标工程底座验收报告](docs/LONG-TERM-ACCEPTANCE-REPORT.md)。整体方向见[当前项目总结](docs/CURRENT-PROJECT-SUMMARY.md)，DeepSeek Harness 接入边界见[专项调研](docs/DEEPSEEK-HARNESS-RESEARCH.md)。

## 项目简介

AI-Factory Manager — 本地优先、跨 Harness、证据驱动、策略控制的 **AI 代码变更保证与草稿交付控制面**。系统通过 A/B/C 三个独立 Agent 角色完成从需求分析到可审计代码变更包的全流程；新安装目标默认均使用 Codex，其他 Provider 作为显式覆盖。

**核心理念**：复用现有 coding-agent Harness 的执行能力，让多个独立角色的方案、执行结果、审查和控制面证据可见，同时不把 Agent 自报当成放行依据。

**项目定位**：本地优先、跨 Harness 的 AI Change Assurance Gateway — 核心不是替代 Codex、Claude Code、CodeWhale 或未来 DeepSeek Harness 等执行器，而是把执行授权、计划、审查、独立取证、人工决策、失败恢复和 draft-only 交付统一管起来。A/B/C 是默认策略角色，不是产品身份。

### 当前项目阶段：内测

- 当前系统尚未正式投入生产使用，数据和接口兼容性不是阻止正确设计的理由。
- 为了简化调用链、修正数据模型或提高闭环可靠性，可以直接重构或重写任何模块，不要求保留不合理的旧实现。
- 重构仍必须保留可验证的迁移、测试和回滚边界，不得用静默数据丢失换取兼容。
- Agent 角色间传递默认采用无损契约：不做字段级静默截断；只执行目标角色可动态配置的总输入/总输出硬上限，超过时明确失败并记录监控证据。
- P0/P1 和七项长期工程底座的本地实现不等于产品总验收完成；持久 scheduler、外部 SCM publish、团队/多实例和 DeepSeek Harness Provider 均不得提前宣称可用。

## 业务流程

### 1. 创建任务
- 用户输入任务名称和需求
- 选择工作区（项目目录和 Git 分支）
- 可选：开启 Ultracode、Workflow，并明确选择执行授权策略；默认需要人工批准，免方案批准的 `direct_execution` 必须显式授权

### 2. 方案生成（聊天群式交互）
```
用户 → 创建任务
A → 思考过程（显示在聊天界面）
A → 生成开发方案（显示在聊天界面）
B → 审查意见（显示在聊天界面）
C → 审查意见（显示在聊天界面）
A → 决策（采纳/拒绝建议，显示在聊天界面）
A → 输出最终方案（显示在聊天界面）
```

### 3. 执行授权
- 默认 `approvalPolicy=required`：用户查看讨论过程后批准或拒绝方案；拒绝时提供反馈，A 重新生成方案并由 B/C 再审
- 可选无人值守模式：必须在规划前显式选择并确认高风险提示；当前兼容字段为 `autoExecute=true`，后端强制风险确认、持久化 consent，并把执行授权 SHA-256 绑定到最终方案
- 无人值守模式默认关闭，不得由全局设置、导入或模板隐式开启，也不得在活跃 run 中切换；导入的历史批准与验证豁免不构成本机授权
- 无人值守方案即使达到最大规划轮次仍未收敛，也会使用最新候选方案继续；因此在 P0 总门禁前只允许明确授权的测试仓库

### 4. 执行开发
- A 执行代码开发
- 修复轮 A 不自行运行构建或测试；控制面在 A 返回后统一执行并持久化 Verification Profile
- B/C 在只读沙箱中进行代码审查（基于 baseCommit diff、未跟踪文件和控制面验证结果）
- 控制面 `verificationResults` 是测试状态的权威证据；A/reviewer 未自行重跑不能据此声称“未经验证”
- 人工模式发现问题时持久化为 `reviewing + paused run`，逐项决策后显式继续
- 人工 decision comment 优先于 reviewer suggestion；人工执行指导按同一 reviewer 快照生效，审查期间更新会使旧审查失效
- 至少启用一个 reviewer，且所有启用 reviewer 都成功并无阻断问题后才算收敛
- 无论采用何种执行授权策略，都不能跳过 Git 隔离边界（默认严格分支或显式托管 worktree）、Verification Profile 或 B/C reviewer

### 5. 完成任务
- 所有审查通过后进入 `awaiting_acceptance`
- 人工可从 `awaiting_acceptance` 要求继续修改，保留任务分支和历史运行
- `direct_execution` 只免方案执行前的交互式批准；只有人工最终验收后才标记 `completed`

## 当前执行隔离策略：严格分支默认 + 托管 worktree 可选

当前项目默认使用**严格分支模式**。P1-07 已实现任务创建时显式选择的托管
`worktree`，只用于同项目隔离并行、高风险自动执行或保留多个现场；它不是模板或全局默认。

### 为什么仍默认严格分支
- 单任务串行开发时，功能分支 + 当前项目目录仍是成本最低且最易理解的流程
- A 负责执行，B/C 负责只读审查，单任务本身不需要多个 Agent 并行写同一工作区
- worktree 会额外占用磁盘并引入独立依赖安装和清理，因此必须由用户按任务显式选择

### 严格分支模式要求
- 执行前必须确认目标项目是 Git 仓库，并记录 `baseCommit`
- 执行前检查工作区 dirty state；存在未提交变更时必须阻止执行或要求人工确认
- 每个任务使用独立任务分支，例如 `ai-task/{taskId}` 或 `ai-task/{taskId}-{slug}`
- `/execute` 前确保当前工作区已经切换到任务分支，且分支从记录的 base commit 创建或可验证
- 同一个 `projectPath` 同一时间只允许一个任务处于 `executing/reviewing`，避免多个任务写同一个工作区
- 执行后必须保存 diff、changed files、测试命令、测试输出、失败日志和最终执行报告
- 支持一键生成 commit 或回滚到执行前状态
- `branch` 字段不能只作为 prompt 文本使用；后端必须真实校验/切换/记录当前分支

### 托管 worktree 模式要求
- 从干净源仓库记录完整 `baseCommit`，在受控根目录创建 `ai-task/{taskId}` 独立分支和工作区
- 持久化源仓库、精确 worktree 路径及其 hash、任务分支、base commit、状态和磁盘用量
- execute admission 必须重新验证目录、分支、祖先关系、生命周期状态和单任务/总磁盘预算
- 服务启动时恢复 `creating/ready/recovery_required` 状态并执行安全 `git worktree prune`
- 活跃 run 禁止清理；脏现场要求二次显式确认；清理只允许已验证的精确目标
- 超预算只能在创建前拒绝新 worktree，不能删除或修改既有任务现场

## 核心功能

### 聊天群式交互界面
- 所有 Agent 的思考过程都作为消息显示
- 审查意见、决策、操作都实时显示
- 用户可以像看聊天记录一样查看整个协作过程

### 消息类型
| 类型 | 图标 | 说明 |
|------|------|------|
| system | ⚙ | 系统消息 |
| thinking | 💭 | Agent 的思考过程 |
| plan | 📋 | 开发方案 |
| review | 🔍 | 审查意见 |
| decision | ✅ | 决策（采纳/拒绝） |
| action | ⚡ | 操作 |

### Agent 角色
| 角色 | 工具 | 头像 | 职责 |
|------|------|------|------|
| A | Codex + `gpt-5.6-sol` | 紫色 | 默认主力；`xhigh` + `fast`（快速），生成方案、决策并执行代码 |
| B | Codex + `gpt-5.6-terra` | 粉色 | 独立 reviewer；`xhigh` + `default`（标准），只读审查方案与代码 |
| C | Codex + `gpt-5.6-terra` | 蓝色 | 独立 reviewer；`xhigh` + `default`（标准），只读审查方案与代码 |
| 人工 | 用户 | 👤 | 选择授权策略、提供反馈并最终验收 |

上述默认值已进入新库配置和旧内置默认迁移；显式自定义值不覆盖。实际 invocation 配置仍以每次调用 span 为权威。

## 命令

### 后端（从 `backend/` 目录）
```bash
npm install
npm run dev          # tsx watch — 热重载开发服务器，端口 :3001
npm test             # node:test + tsx，后端单元测试（当前 512 个用例）
npm run test:trusted-kernel # 策略覆盖、数据库故障注入和 OS 边界门禁
npm run test:integration    # 真实隔离 MySQL + 临时 Git + 假 Codex/P1 数据与 worktree
npm run test:n-minus-two    # schema 13/14 到当前 schema 的升级门禁
npm run benchmark:task-summary # 10k 消息 + 100 MiB artifact 摘要 benchmark
npm run data:drill -- --source <backup> --scratch <dir> # 隔离恢复机制演练；不替代月度生产等价演练
npm run test:windows-chaos  # Windows 原生 containment 100 轮混沌
npm run build        # tsc → dist/
npm start            # node dist/index.js
```

### 前端（从 `frontend/` 目录）
```bash
npm install
npm run dev          # Vite 开发服务器，端口 :5173，代理 /api 和 /socket.io 到 :3001
npm run build        # vue-tsc && vite build
npm run preview      # Vite 预览生产构建
npm run test:e2e     # Playwright E2E 测试
```

### E2E 测试（从根目录）
```bash
npm run test:e2e     # 运行前后端集成测试
```

## 架构

```
backend/                    Express + TypeScript (CommonJS, ES2022)
  src/
    index.ts                入口 — Express + Socket.IO 设置，挂载路由，注册 Agent
    config.ts               从环境变量加载 MySQL 凭据
    db.ts                   mysql2/promise 连接池
    migrate.ts              迁移 ledger/checksum/数据库锁 + 兼容升级
    routes/
      tasks.ts              任务 CRUD + 操作 API（plan/approve/execute/complete/stop/chat/review-decision/commit/rollback/agent-config/runs/export/import）
      workspace.ts          工作区扫描 + Git 分支 + 验证 + Verification Profile API
      settings.ts           系统设置 + Agent 配置 + 动态内容限制 + 健康检查 + 统计 API
      governance.ts         版本化风险策略、预评估、任务模板、治理/验证包和创建效率指标
      observability.ts      指标、导出、持久告警和 SLO 配置
      delivery.ts           draft-only preview、prepared request 与短期显式授权
      evidence-references.ts context-only 上游证据引用
      recommendations.ts    本机历史证据只读建议
      system.ts             本地/团队/多实例部署能力权威声明
    services/
      session/
        session-manager.ts      会话、授权、状态、run 与旧数据安全降级
        agent-orchestrator.ts   方案/执行/验证/reviewer 循环
      process-supervisor.ts     子进程、取消、总/无进展超时与输出上限
      resource-governor.ts      全局/角色并发及运行资源门禁
      task-state-machine.ts     集中合法状态边
      task-audit-service.ts     授权记录和追加式哈希审计
      evidence-bundle-service.ts  可复算导出清单
      issue-lifecycle.ts        reviewer 问题 fingerprint 与生命周期
      verification-profile-service.ts  Profile 检测与配置
      verification-baseline-service.ts 基线绑定、分类与离线复算
      task-history-store.ts    正规化追加式历史与 legacy 迁移/回滚
      task-import-service.ts   单事务 import 与外部证据降权
      artifact-retention-service.ts CAS 保留、可恢复 GC 与完整性校验
      data-backup-service.ts   从一致性 SQL 快照推导 artifact 清单的备份和非覆盖恢复
      risk-policy-service.ts   版本化风险决策、模板、admission 与实际写后重评估
      review-efficiency-service.ts reviewer/验证/人工决策效率指标
      task-worktree-service.ts 托管 worktree 生命周期、恢复、预算和精确清理
      task-dependency-service.ts 持久任务 DAG、环检测、readiness 与 admission gate
      task-evidence-reference-service.ts 已验收依赖的 context-only 证据绑定
      governance-pack-service.ts 风险/Verification pack 校验、impact 与显式激活
      delivery-service.ts    draft-only 本地准备、证据绑定和授权
      historical-recommendation-service.ts 同仓库终态样本的只读建议
      deployment-capability-service.ts fail-closed 部署能力声明
      child-environment-policy.ts Provider/Verification 子进程最小环境策略
      observability/           脱敏结构化事件、指标、SLO 和告警
      agent/
        base-adapter.ts         Agent 适配器基类（异步 CLI、跨平台、重试、任务级进程树跟踪）
        claude-code-adapter.ts  Claude Code CLI 适配器
        codex-adapter.ts        Codex CLI 适配器
        codewhale-adapter.ts    CodeWhale CLI/HTTP 适配器
        provider-contract.ts    Agent Harness capability manifest 与角色契约
        provider-registry.ts    编译 Provider 注册表与不可执行候选评估目录
      agent-invocation-service.ts Agent 调用 span 持久化与 task/run/iteration/role 聚合
      content-limit-service.ts 动态任务字段与 A/B/C 输入输出字符上限
      git-service.ts        严格分支模式 Git 操作（execFileSync 防注入、checkout/commit/rollback/verify）
    types/
      session.ts            会话类型定义（TaskStatus 含 awaiting_acceptance）
      agent.ts              Agent 适配器类型（含 cliPath 属性）
      api.ts                API 类型定义
    utils/
      http.ts               HTTP 工具函数
      result.ts             统一响应格式
      paths.ts              路径工具
    schema/
      04-tasks-table.sql    任务表 + task_logs（含 base_commit 列）
      07-settings-table.sql 设置表（Agent 配置持久化）
      08-task-runs-table.sql 运行实例表
      09-verification-profiles.sql 验证配置表
      10-agent-invocations.sql Agent 调用监控表
      11—14                 审计/授权、持久 lease、资源治理、workspace artifact
      15-task-history-artifacts.sql 正规化任务历史、通用 CAS 与生命周期操作
      17-verification-baselines.sql 不可变 Verification baseline
      18-observability-slo.sql 结构化事件、持久告警和 invocation request ID
      19-risk-policy-templates.sql 风险策略版本、决策、模板与创建指标
      20-task-worktrees.sql  可选托管 worktree 生命周期
      21-task-dependencies.sql 持久任务依赖 DAG
      22-governance-packs.sql 治理/验证包与显式 activation
      23-delivery-requests.sql draft delivery request 与独立授权
      24-task-evidence-references.sql context-only 证据引用

frontend/                   Vue 3 + Vite + Element Plus
  src/
    main.ts                 应用引导
    views/
      TaskConsoleView.vue   任务控制台（主页面，含 retry/commit/rollback 处理）
      SettingsView.vue      设置页面（Agent 配置 + 风险策略/模板 + 健康检查 + 系统统计）
      NotFoundView.vue      404 页面
    components/
      TaskList.vue          任务列表组件（搜索、加载更多）
      TaskHeader.vue        任务头部（状态、生成方案、开始执行、验收完成、提交变更、回滚代码、运行记录、三种重试按钮）
      MessageList.vue       消息列表（Markdown 渲染、XSS 防护）
      ChatInput.vue         聊天输入组件
      CreateTaskDialog.vue  创建任务对话框（模板、风险预评估、项目/分支、严格分支/worktree）
      ApproveDialog.vue     人工确认对话框
      ReviewPanel.vue       代码审查面板（决策状态、comment 输入、采纳/拒绝/稍后/待决策统计）
      TaskTimeline.vue      任务时间线
      PlanDiff.vue          方案版本对比
      TokenCostTrend.vue    Token 消耗趋势
      AgentConfigPanel.vue  任务级 Agent 配置面板（provider/model/cliPath/enabled）
      HarnessCatalogPanel.vue Provider manifest 与不可执行候选目录
      RunDetailDialog.vue   运行与调用监控（轮次、角色字符/Token、调用 span）
      ExecutionProcessPanel.vue  证据、verification 与 reviewer 效率指标
      GovernancePolicyPanel.vue 风险策略、保护路径、模板和样本量提示
      GovernancePackCatalogPanel.vue 治理/验证包 preview、impact 与激活
      TaskDependencyPanel.vue 任务依赖状态与跨项目 readiness
      EvidenceReferencePanel.vue 已验收依赖的 context-only 证据引用
      DraftDeliveryPanel.vue draft delivery 本地准备与授权状态
      TaskRecommendationPanel.vue 历史证据只读建议
      DeploymentCapabilityPanel.vue 本地/团队/多实例能力声明
    composables/
      useTaskApi.ts         任务 API（含运行记录、调用监控、审查决策和 Git 操作）
      useTaskWebSocket.ts   任务 WebSocket（增量推送 + 自动重连）
      useApi.ts             通用 API（含健康、统计、Agent 和动态内容限制配置）
    types/
      task.ts               任务类型定义（ExecutionVersion 含 changedFiles/testCommand/failureLog；CodeIssue 含 decision/comment/decidedAt）
    utils/
      format.ts             格式化工具函数（时间、数字、文件大小）
      status.ts             状态工具（getStatusType/getStatusLabel/getAgentLabel/getAvatarLabel）
    router/
      index.ts              路由配置
```

## 数据库

下列 SQL 片段用于说明核心字段，不是完整现行 DDL；权威定义是 `backend/schema/`
01—24、`backend/src/schema-version.ts` 与 `backend/src/migrate.ts` 的 introspection 兼容步骤。P1 新建任务以
`history_storage_version=1` 使用正规化历史，tasks 上的旧 JSON 列只承担兼容/迁移边界，
不得继续把它们描述为唯一权威存储。

P1 与长期工程底座主要表组：

- `content_artifacts`、`task_history_records`、`task_imported_evidence`、
  `task_history_migration_backups`、`data_lifecycle_operations`；
- `verification_baselines`；
- `observability_events`、`observability_alerts`；
- `risk_policy_versions`、`task_policy_decisions`、`task_templates`、
  `task_creation_metrics`；
- `task_worktrees`；
- `task_dependencies`、`task_dependency_graph_mutex`；
- `governance_packs`、`governance_pack_activations`；
- `delivery_requests`、`delivery_authorizations`；
- `task_evidence_references`。

### tasks 表
```sql
CREATE TABLE tasks (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  requirement TEXT NOT NULL,
  status ENUM('planning','plan_ready','approved','executing','reviewing','awaiting_acceptance','completed','failed','cancelled') NOT NULL DEFAULT 'planning',
  auto_execute BOOLEAN DEFAULT FALSE,
  ultracode BOOLEAN DEFAULT FALSE,
  workflow BOOLEAN DEFAULT FALSE,
  project_name VARCHAR(255),
  project_path VARCHAR(500),
  branch VARCHAR(100) DEFAULT 'main',
  base_commit VARCHAR(40) DEFAULT NULL COMMENT '执行前基准 commit SHA',
  messages JSON,
  plan_versions JSON,
  final_plan JSON,
  human_approval JSON,
  execution_versions JSON,
  code_reviews JSON,
  agent_config JSON,
  token_usage JSON,
  created_at TIMESTAMP,
  updated_at TIMESTAMP
);
```

### task_runs 表
```sql
CREATE TABLE task_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  task_id BIGINT NOT NULL,
  run_type ENUM('plan', 'execute') NOT NULL,
  status ENUM('running', 'paused', 'completed', 'failed', 'cancelled') NOT NULL DEFAULT 'running',
  agent_role ENUM('A', 'B', 'C') NOT NULL DEFAULT 'A',
  result JSON,
  error_message TEXT,
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TIMESTAMP NULL,
  INDEX idx_task_id (task_id),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);
```

### settings 表
```sql
CREATE TABLE settings (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  `key` VARCHAR(100) NOT NULL UNIQUE,
  value JSON NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_key (`key`)
);
```

### verification_profiles 表
```sql
CREATE TABLE verification_profiles (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  project_path VARCHAR(500) NOT NULL,
  name VARCHAR(255) NOT NULL DEFAULT 'Default',
  commands JSON NOT NULL COMMENT '[{"name":"test","command":"npm test","required":true,"timeout":120000}]',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE INDEX idx_project_path (project_path)
);
```

### 时区处理

- MySQL 连接时区：`+00:00`（UTC），见 `backend/src/db.ts`
- SQL 时间戳：使用 `UTC_TIMESTAMP()` 而非 `NOW()`，确保与连接时区一致
- Schema 默认值：`CURRENT_TIMESTAMP` 使用服务器本地时间（应用代码会覆盖）
- 前端显示：`toLocaleString('zh-CN')` 自动转换为用户本地时区

## API 接口

### 任务管理
- `GET /api/v1/tasks` — 获取任务列表（支持分页：page, limit, status, projectPath, summary）
- `GET /api/v1/tasks/:id` — 获取任务详情
- `POST /api/v1/tasks` — 创建任务
- `DELETE /api/v1/tasks/:id` — 删除任务

### 任务操作
- `POST /api/v1/tasks/:id/plan` — 生成方案（防止重复启动，失败标记 failed）
- `POST /api/v1/tasks/:id/approve` — 人工确认（拒绝时自动回流到 A）
- `POST /api/v1/tasks/:id/execute` — 开始或继续执行（approved/failed/reviewing/awaiting_acceptance → 执行循环）
- `POST /api/v1/tasks/:id/guidance` — 持久化执行阶段人工指导，在下一个 Agent 边界生效
- `POST /api/v1/tasks/:id/complete` — 人工验收（awaiting_acceptance → completed）
- `POST /api/v1/tasks/:id/stop` — 停止任务
- `POST /api/v1/tasks/:id/chat` — 与 A 对话
- `POST /api/v1/tasks/:id/review-decision` — 审查决策（adopted/rejected/deferred + comment）
- `POST /api/v1/tasks/:id/commit` — 提交任务分支变更（严格分支模式）
- `POST /api/v1/tasks/:id/rollback` — 回滚到基准 commit（严格分支模式）
- `PUT /api/v1/tasks/:id/agent-config` — 更新任务级 Agent 配置覆盖
- `GET /api/v1/tasks/:id/runs` — 获取运行实例列表
- `GET /api/v1/tasks/:id/monitoring` — 获取循环轮次、角色流量和逐调用 span
- `GET /api/v1/tasks/:id/verification-baselines` — 获取不可变 Verification baseline 证据
- `PUT /api/v1/tasks/:id/verification-waiver` — 保存带 actor/scope/reason/expiry 的最小 waiver
- `DELETE /api/v1/tasks/:id/verification-waiver` — 撤销 waiver
- `GET /api/v1/tasks/:id/worktree` — 获取托管 worktree 生命周期与磁盘信息
- `POST /api/v1/tasks/:id/worktree/cleanup` — 显式清理已验证目标；活跃 run/脏现场受门禁
- `GET /api/v1/tasks/:id/logs` — 查询 task correlation 的结构化脱敏事件
- `GET /api/v1/tasks/:id/export` — 导出任务数据
- `POST /api/v1/tasks/import` — 导入任务数据

### 治理与可观测性
- `GET/PUT /api/v1/governance/risk-policy` — 获取或创建版本化风险策略
- `POST /api/v1/governance/risk-assessment` — 预评估仓库、路径、规模、验证和预算风险
- `GET/POST /api/v1/governance/task-templates` — 列出或创建不含自动授权/waiver 的任务模板
- `GET /api/v1/governance/task-template-metrics` — 获取模板/非模板创建耗时原始指标
- `GET /api/v1/observability/metrics` — 按任务、Provider、模型和阶段查询成本/运行指标
- `GET /api/v1/observability/export` — 导出可观测性证据
- `GET /api/v1/observability/alerts` — 查询持久 SLO 告警
- `GET/PUT /api/v1/observability/slo` — 获取或更新受 5 分钟检测上限约束的 SLO 配置
- `GET /api/health` — 无依赖 liveness；`GET /api/ready` — 数据库/迁移/关闭状态 readiness

### 工作区
- `GET /api/v1/workspace/projects` — 获取项目列表
- `GET /api/v1/workspace/branches?path=xxx` — 获取 Git 分支
- `GET /api/v1/workspace/validate?path=xxx` — 验证工作区
- `GET /api/v1/workspace/verification?path=xxx` — 获取项目验证配置
- `PUT /api/v1/workspace/verification` — 更新项目验证配置

### 设置
- `GET /api/v1/settings/status` — 系统状态检查
- `GET /api/v1/settings/agents` — 获取 Agent 配置
- `PUT /api/v1/settings/agents` — 更新 Agent 配置（持久化到数据库）
- `GET /api/v1/settings/content-limits` — 获取任务字段与 A/B/C I/O 字符上限
- `PUT /api/v1/settings/content-limits` — 更新动态字符上限；活跃任务期间禁止修改
- `GET /api/v1/settings/iterations` — 获取方案/执行循环的全局基础最大轮数
- `PUT /api/v1/settings/iterations` — 更新全局基础最大轮数；活跃任务期间禁止修改
- `GET /api/v1/settings/agents/health` — Agent CLI 可执行性检查（命令存在、响应时间）
- `POST /api/v1/settings/agents/:role/probe` — 用户显式触发真实推理/鉴权探测
- `GET /api/v1/settings/stats` — 系统统计（任务数、状态分布、活跃度）

## WebSocket 事件

### 任务订阅
- `task:subscribe` — 订阅任务更新
- `task:unsubscribe` — 取消订阅

### 任务更新（关键变更快照）
- `task:update` — 创建 run、写入执行版本等关键变更后的任务快照

### 增量更新
- `task:message-added` — 新消息到达
- `task:status-changed` — 任务状态变更

## 环境变量

| 变量 | 用途 |
|------|------|
| `AI_FACTORY_MYSQL_HOST/PORT/DATABASE/USER/PASSWORD` | MySQL 连接 |
| `AI_FACTORY_MANAGER_PORT` | 后端端口（默认：3001） |
| `AI_FACTORY_MANAGER_HOST` | 后端主机（默认：localhost） |
| `AI_FACTORY_ROOT` | AI-Factory 根目录（默认：D:/WorkSpace/AI-Factory） |
| `AI_FACTORY_PROJECT_ROOTS` | 允许扫描的项目目录（逗号分隔） |
| `AI_FACTORY_CORS_ORIGIN` | CORS 允许的来源（默认：http://localhost:5173） |
| `AI_FACTORY_CONTROL_TOKEN` | 本地写 API/WS 控制令牌；省略时进程内随机生成 |
| `AI_FACTORY_MAX_REQUEST_BODY_BYTES` | HTTP 请求体硬上限（默认 8 MiB） |
| `AI_FACTORY_MAX_WRITE_REQUESTS_PER_MINUTE` | 本地写请求每分钟上限（默认 120） |
| `AI_FACTORY_MAX_AGENT_OUTPUT_BYTES` | 单次 Agent 输出字节上限（默认 8 MiB） |
| `AI_FACTORY_MAX_AGENT_CONCURRENCY[_A/_B/_C]` | 全局及角色并发上限 |
| `AI_FACTORY_TASK_MAX_ARTIFACT_BYTES` | 单任务 artifact 硬预算 |
| `AI_FACTORY_WORKSPACE_ARTIFACTS_DIR` | 内容寻址 artifact 根目录 |
| `AI_FACTORY_WORKTREE_MAX_BYTES` | 单个托管 worktree 磁盘预算（默认 2 GiB） |
| `AI_FACTORY_WORKTREE_TOTAL_MAX_BYTES` | 全部托管 worktree 总预算（默认 10 GiB） |
| `AI_FACTORY_WORKTREE_ROOT` | 可选托管根目录；默认使用源仓库外的 sibling 根目录 |
| `AI_FACTORY_AGENT_NO_PROGRESS_TIMEOUT_MS` | Agent 无进展超时（默认 180 秒） |
| `AI_FACTORY_VERIFICATION_NO_PROGRESS_TIMEOUT_MS` | 验证无进展超时（默认 300 秒） |
| `AI_FACTORY_SHUTDOWN_TIMEOUT_MS` | 优雅关闭硬截止（默认 15 秒） |
| `AI_FACTORY_PROMPT_FILE_MAX_AGE_MS` | 临时 prompt 文件最大保留期 |
| `AI_FACTORY_E2E_MYSQL_DATABASE` | 浏览器 E2E 专用库，名称必须以 `_e2e` 结尾 |
| `GH_TOKEN` / `GITHUB_TOKEN` | GitHub API 访问令牌 |

## 共享工具函数

### 后端
- `utils/paths.ts` — 路径验证：`getAllowedProjectRoots()`、`isValidProjectPath()`
- `utils/http.ts` — HTTP 工具：`getSafeErrorMessage()`、`getErrorStatus()`、`getErrorMessage()`
- `utils/result.ts` — 响应格式：`success()`、`error()`

### 前端
- `utils/format.ts` — 格式化：`formatTime()`、`formatNumber()`
- `utils/status.ts` — 状态工具：`getStatusType()`、`getStatusLabel()`、`getAgentLabel()`、`getAvatarLabel()`
- `composables/useTaskApi.ts` — 任务 API：统一错误处理、加载状态
- `composables/useApi.ts` — 通用 API：settings、health 端点

## 约束

- 仅限本地 — 不暴露到网络
- 跨平台支持：Windows (PowerShell) / macOS/Linux (bash)
- Agent 通过 CLI 调用（claude、codex、codewhale）
- 数据库使用 MySQL，任务 ID 使用自增 BIGINT

## 配置文件

### .env.example
项目根目录包含 `.env.example` 文件，列出所有环境变量。使用方法：
```bash
cp .env.example .env
# 编辑 .env 填入实际值
```

### ESLint + Prettier
```bash
npm run lint        # 检查代码规范
npm run lint:fix    # 自动修复
npm run format      # 格式化代码
```

### Vitest（前端单元测试）
```bash
cd frontend
npm run test        # 运行测试
npm run test:watch  # 监听模式
```

## Agent CLI 调用关键信息

### Claude Code（显式可选 Provider）
```bash
# 非交互式调用
claude -p --output-format json --max-turns 50 --permission-mode auto

# 输出格式
{"type":"result","result":"实际内容","usage":{"input_tokens":N,"output_tokens":N},...}

# 关键点
- 使用 `--output-format json` 获取结构化输出
- 提取 `result` 字段作为消息内容
- writable 调用使用 `--permission-mode auto`；只读调用使用 `dontAsk`，通过 `--tools Read,Glob,Grep` 强制只读并禁用会话持久化，避免 `plan` 模式引入外部计划文件和 `ExitPlanMode` 协议
- writable 调用支持会话连续性（通过 session_id），只读审查不复用会话
- Token 输入统计包含普通输入、cache creation 和 cache read
```

### Codex（A/B/C 默认 Provider）
```bash
# A：快速主力，写任务工作区
cat prompt.txt | codex exec --json --ephemeral --model gpt-5.6-sol --config model_reasoning_effort="xhigh" --config service_tier="fast" --sandbox workspace-write -

# B/C：标准速度、独立只读 reviewer
cat prompt.txt | codex exec --json --ephemeral --model gpt-5.6-terra --config model_reasoning_effort="xhigh" --config service_tier="default" --sandbox read-only -

# 输出格式
{"type":"thread.started","thread_id":"..."}
{"type":"item.completed","item":{"type":"agent_message","text":"实际输出"}}
{"type":"turn.completed","usage":{"input_tokens":N,"output_tokens":N}}

# 关键点
- 从 stdin 读取 prompt，使用临时会话避免污染用户会话
- reviewer 使用 `read-only`，执行者使用 `workspace-write`
- A/B/C 都使用独立 ephemeral 调用，不能跨角色复用会话
- 逐行解析 JSONL，提取最后一条 `agent_message`、精确 Token 和 thread ID
- `error`、`turn.failed` 或没有最终消息都视为失败，不能伪装成成功审查
```

### CodeWhale（显式可选 Provider）
```bash
# 非交互式调用
codewhale --model deepseek-v4-flash --sandbox-mode read-only exec --auto --output-format stream-json "<prompt>"

# 关键点
- 短 prompt 使用 argv；超过 Windows 命令行限制时写入目标仓库 `.git/ai-factory-prompts/` 的 UTF-8 文件，再传递只读文件指令
- reviewer 使用 `read-only`，执行者使用 `workspace-write`
- 解析 stream-json，提取最终消息、精确 token 和结构化错误
- 代码审查 JSON 内部引用不得使用未转义 ASCII 双引号，输出前按 `JSON.parse` 语义自检
```

## V5.2 核心改进记录

### 1. 安全加固
- 路径遍历防护：workspace 路由验证所有路径参数
- CORS 限制：从环境变量读取允许的来源
- Shell 注入修复：CodeWhale 使用 stdin 传递 prompt
- WebSocket CORS：与 Express 使用相同的 CORS 配置

### 2. 类型安全
- TaskRow/TaskSummaryRow 接口替代 any 类型
- 消除所有 `as any` 类型转换
- 消除所有 `catch (err: any)` 模式
- 统一 AgentConfig 类型（重命名为 TaskAgentConfig）

### 3. 代码清理
- 移除 V4 遗留代码（~8000 行）
- 移除未使用的依赖（dayjs）
- 移除未使用的导出函数
- 移除未使用的组件和目录
- 统一 API 层（useTaskApi + useApi）

### 4. 性能优化
- YAML 配置文件缓存（5 分钟 TTL）
- WebSocket 消息增量推送，关键结构变更才发送任务快照
- Markdown 渲染缓存（按消息 ID）
- Element Plus 图标按需导入

### 5. UX 改进
- 任务列表加载状态（v-loading）
- 空状态提示（el-empty）
- WebSocket 连接状态指示器
- WebSocket 自动重连 + 手动重连按钮
- 所有错误有用户反馈（ElMessage）
- 所有表单有验证提示

### 6. 测试覆盖（V5.2 当时基线）
- 后端：190 个测试（状态机、路由、适配器、调用监控、真实子进程树、临时 Git 仓库、工具函数）
- 前端：60 个单元测试
- 浏览器：7 个隔离 E2E，用唯一任务夹具并按 ID 清理
- Vitest 配置 + happy-dom 环境

### 7. 工具链
- ESLint + Prettier 配置
- Element Plus 自动导入（unplugin-vue-components）
- .env.example 环境变量文档

## V5.0/V5.1 核心改进记录

### 1. V1-V4 遗留代码清理
- 删除约 8000 行遗留代码
- 移除 10 个旧路由和 17 个旧服务文件
- 精简后端从 ~40 个文件到 24 个

### 2. 性能优化
- SessionManager 使用 `JSON_ARRAY_APPEND` 增量更新
- 避免全量读写 JSON 字段
- WebSocket 增量推送（消息、状态变更）

### 3. 错误处理与重试
- Agent 适配器支持自动重试（指数退避）
- 统一错误类型 `ApiError`
- 前端统一错误处理函数 `handleError()`

### 4. 安全性
- XSS 防护：使用 DOMPurify 清理 Markdown HTML
- 白名单标签和属性
- 输入验证和路径安全检查

### 5. 代码质量
- TaskConsoleView 组件分解（1300 行 → 6 个组件）
- 提取公共工具函数 `utils/format.ts`
- 前后端类型统一

### 6. 跨平台支持
- 自动检测平台（Windows/macOS/Linux）
- PowerShell 和 bash 双模式支持
- 脚本自动转换

### 7. 证据包机制
- 执行时自动提取 git diff 和测试输出
- B/C 审查基于证据而非纯文本报告
- `extractEvidence()` 方法解析执行结果

### 8. 任务状态管理
- 修复新任务误判为"正在执行"的问题
- `isExecuting` 需要检查是否有 Agent 活动
- 防止重复启动 `/plan` 和 `/execute`

### 9. 方案拒绝回流
- 拒绝方案时记录反馈消息
- 重置状态为 `planning`
- 自动触发新一轮方案循环

### 10. Agent 配置持久化
- 创建 `settings` 表存储配置
- 添加 `unregisterAgent()` 方法
- 配置变更自动持久化到数据库

## 已知问题和修复（V5）

### 已修复
1. **Codex/CodeWhale prompt 传递不可靠**：使用 stdin + 平台安全引用传递 prompt
2. **B/C 并行审查消息丢失**：`SessionManager` 对同一任务的 JSON 读改写操作串行化
3. **Claude Code 输出解析**：Claude Code JSON 输出中的 `result` 字段会被提取为消息正文
4. **WebSocket 实时推送**：消息使用增量事件，避免同一条消息再推送完整快照
5. **任务卡住恢复**：后端重启时自动恢复 `executing` 状态的任务
6. **方案循环收敛**：支持最小迭代次数，防止过早收敛；支持 JSON 结构化收敛判断
7. **自增 ID**：任务 ID 从 UUID 改为 MySQL 自增 BIGINT，API/前端全链路使用字符串避免精度丢失
8. **新任务误判执行中**：修复 `isExecuting` 逻辑，需要检查 Agent 活动
9. **实时状态不一致**：关键结构更新推送快照，消息和状态使用增量事件
10. **方案拒绝回流**：拒绝后自动触发新一轮方案循环
11. **重复启动**：`/plan` 和 `/execute` 检查 `isExecuting` 防止并发
12. **XSS 漏洞**：使用 DOMPurify 清理 Markdown HTML
13. **Agent 配置持久化**：配置存储在数据库，启动时加载
14. **可取消执行**：Agent 适配器保存 child process 句柄，stopTask 可终止进程
15. **CodeWhale shell 注入**：改用 stdin 传递 prompt 避免命令注入
16. **优雅关闭**：SIGTERM/SIGINT 处理器正确清理资源
17. **路径遍历漏洞**：workspace 路由验证所有路径参数
18. **CORS 安全配置**：从环境变量读取允许的来源
19. **WebSocket CORS**：WebSocket 服务器使用与 Express 相同的 CORS 配置
20. **滚动按钮修复**：MessageList 暴露 scrollToTop/scrollToBottom 方法
21. **V4 遗留清理**：移除 settings.ts 中的 V4 路径引用
22. **硬编码路径**：提取为环境变量 AI_FACTORY_PROJECT_ROOTS
23. **AgentConfig 类型统一**：重命名为 TaskAgentConfig 消除歧义
24. **TaskRow 类型安全**：定义 TaskRow/TaskSummaryRow 接口替代 any
25. **catch 类型安全**：所有 catch 块使用 unknown + instanceof 检查
26. **import 一致性**：所有后端 import 使用 .js 扩展名
27. **人工裁决语义丢失**：A 修复 prompt 现在携带 issue comment，并声明人工裁决优先于 reviewer 原建议
28. **审查快照竞态**：B/C 使用同一人工指导快照；审查期间新增指导时禁止旧结果收敛
29. **待验收无法返工**：`awaiting_acceptance` 支持人工指导后保留现场重新执行
30. **修复轮重复测试/后台进程**：A prompt 禁止修复轮执行构建、测试、后台任务和 shell 管道，验证统一由控制面运行
31. **验证证据被 reviewer 忽略**：代码审查 prompt 单列控制面权威验证摘要，避免把 A 的“未自行运行”误判成未验证
32. **格式修复语义漂移**：格式修复不得新增问题或提高严重度，medium/low 和可选建议按固定规则降级
33. **CodeWhale JSON 引号错误**：初次审查与格式修复都要求转义内部 ASCII 双引号并进行 JSON.parse 语义自检

## 真实 A/B/C 闭环验收（2026-07-15）

- 控制面任务：Task 13；目标仓库：`zay-test-spring-boot`
- 历史 Agent 配置：A=Claude Code + DeepSeek V4 Pro，B=Codex + GPT-5.5，C=CodeWhale + DeepSeek V4 Pro（仅记录 2026-07-15 Task 13 的真实事实，不是当前新库默认值）
- 严格分支：`ai-task/13`，base `1ed7f5b`，最终 commit `1ecf1e3`（`feat: add time zone conversion API`）
- 交付：`GET /api/v1/time/convert`、DTO、固定安全错误、精确安全放行、文档、JUnit 4.13.2
- 独立验收：聚焦 profile 81 tests passed；B/C 最终均为零 issue；控制面提交后工作区干净并由人工验收进入 `completed`
- 完整 `mvn test` 的历史基线例外：未修改的 `Test0003` 有两项异常失败，`Test01#test2` 读取 `System.in` 导致 Surefire 停滞；本任务未通过改旧测试伪造全绿
- 本次真实流程直接验证了方案循环、严格分支、未跟踪文件证据、人工采纳/拒绝、指导快照、required gate、返工、双 reviewer 收敛、控制面 commit 和人工 complete

## 后续值得迭代

本节保留既有 backlog 线索；正式优先级、依赖、量化验收和 no-go 统一见 [产品与工程路线图](docs/PRODUCT-ROADMAP.md)，冲突时以后者为准。

### P1 中期工程闭环（2026-08-14）

- [x] P1-01：正规化追加式任务历史、内容寻址 artifact、完整 revision/tombstone payload 离线复算与 fold、同事务导出快照、schema v3 防 history 降级、篡改检测、保留/GC 和摘要 benchmark
- [x] P1-02：reviewer-only retry、稳定 fingerprint、问题生命周期、adopted 证据与效率指标
- [x] P1-03：Verification 基线差分、可离线复算比较、actor/scope/reason/expiry waiver、路径前置门禁、规范化源仓库 Profile 身份与 worktree detection/execution cwd 分离，以及 checkpoint/人工验收时对当前 Profile 的事务内复算
- [x] P1-04：脱敏结构化日志、全链 correlation、成本/队列/恢复指标、SLO/持久告警和 health/readiness 分离
- [x] P1-05：事务化 import、中断 DDL 可恢复迁移、checksum/锁、N-2、一致性 SQL/CAS 备份、非覆盖恢复和数据保留策略
- [x] P1-06：版本化风险策略、创建/admission/实际写后重评估、高风险在 reviewer 前原子降级人工、无隐式授权模板和治理 UI
- [x] P1-07：显式可选 worktree、同项目隔离、创建与清理崩溃窗口恢复、cleanup/admission/recovery 共用项目锁、活跃 writer 门禁，以及启动/周期 run-recovery 后同轮二次收敛、精确清理和磁盘预算

以上勾选仅表示工程实现和本地门禁通过。≥98% 成功率、人工决策/模型调用/模板耗时降幅、95% 故障根因覆盖和月度生产等价 RPO/RTO 仍需真实样本，P1 产品总验收保持 `in_progress`；详见 [P1 验收报告](docs/P1-ACCEPTANCE-REPORT.md)。

### 长期工程底座（2026-08-24）

- [x] Provider Contract v1：版本化 capability manifest、编译注册表、角色契约、manifest/runtime 配置 hash；DeepSeek Harness 仅为 `registered=false`、`selectable=false` 候选
- [x] Governance pack：精确 schema/hash、builtin/imported-untrusted 分级、impact preview、显式激活和风险放宽二次确认；不继承授权、waiver 或 secret
- [x] 任务依赖 DAG：持久依赖、原子环检测、completed gate、执行 admission 重验与跨项目 readiness；依赖就绪不自动派发
- [x] 可复用证据引用：只引用本机已验收 completed 依赖，完整绑定 snapshot/artifact/audit/hash；固定 `context_only`、`unsigned_internal`
- [x] Draft delivery 底座：本地 preview、prepared request、短期授权和证据漂移重验；`publish=false`，无真实外部 adapter
- [x] 历史证据建议：同仓库合格终态样本的只读 advisory；不自动应用，不授予 direct execution
- [x] 部署能力声明：`local_single_instance` supported；team/multi-instance blocked

以上勾选只表示七项长期工程底座通过本地门禁。持久任务级 scheduler、真实 GitHub/GitLab publish、外部签名、团队/多实例和候选 Harness conformance 仍未完成，长期产品总目标保持 `in_progress`；详见[长期目标工程底座验收报告](docs/LONG-TERM-ACCEPTANCE-REPORT.md)。

### P1 - 闭环质量
- [x] 采纳项可追踪验证：issue fingerprint 关联后续执行版本、验证与 reviewer 复核证据
- [ ] Run Detail 增强：按 run/iteration 查看 diff、未跟踪文件和结构化验证输出
- [x] Verification Profile 前端编辑器：命令、required、timeout 与 Maven/Gradle/.NET 自动检测
- [x] 明确授权测试仓库中的真 A/B/C smoke（Task 13，2026-07-15）
- [x] reviewer-only retry：格式或传输失败只重试失败 reviewer，不让 A 空跑、不重复项目验证
- [x] 跨 reviewer 根因合并：稳定 fingerprint 保留 B/C 来源与人工裁决
- [x] 问题生命周期：`open/resolved/reopened/waived` 与结构化解决证据
- [x] 基线差分，以及 actor/scope/reason/expiry waiver；过期或 profile 变化 fail-closed
- [x] 结构化路径策略：任务级 allow/deny，deny 优先并在 reviewer 前阻断
- [x] Windows 原生 Job Object/ACL containment、独立 no-progress timeout 和 100 轮 stop/timeout/shutdown 混沌
- [x] active invocation spans：按 task/run/iteration 记录来源角色、目标角色、阶段、字符、字节、Token、耗时和状态

### P2 - 操作效率
- [ ] 失败、等待人工决策和待验收的桌面通知
- [x] 任务模板与风险策略（按仓库、路径、变更规模、验证覆盖和预算配置；高风险强制人工）
- [ ] 持久多项目任务 scheduler 和长期成功率/耗时/Token 趋势（依赖 DAG/readiness 与分任务/模型/Provider/阶段查询已实现；自动派发、重启恢复和长期样本未形成）
- [x] 可选 worktree 模式，仅用于同项目并行、高风险自动任务和现场保留，默认仍为严格分支
- [ ] verify-only 入口：接收任意 Agent/IDE/人工已有变更并输出统一可信 evidence bundle

### P3 - 扩展性
- [x] task/project 数据库持久 lease、heartbeat、expiry takeover 与 BIGINT fencing（当前仍按本地单实例产品边界交付）
- [x] Provider Contract v1、治理/验证包、context-only 证据引用和 draft-only 本地交付底座
- [ ] Provider Contract v2 与通用 conformance runner；DeepSeek Harness 先做固定版本只读实验
- [ ] 签名 evidence bundle、key rotation 与独立离线验证 CLI
- [ ] GitHub/GitLab 最小权限 draft adapter、secret broker、crash-safe outbox 与幂等恢复
- [ ] 多实例产品化所需 RBAC、secret 管理和持续 split-brain 混沌
- [ ] 国际化支持（确有多语言用户后再引入）

## 测试状态

### 后端测试
- 测试框架：node:test + tsx
- 测试数量：512 个
- 覆盖模块：
  - Agent 生命周期：重试、任务级停止、完整子进程树终止
  - Orchestrator：收敛、人工暂停、项目租约、证据与安全命令执行
  - SessionManager：JSON 解析、状态转换、任务锁和配置继承
  - 路由：真实验证函数、恢复门禁和路径校验
  - Git：临时仓库中的基准祖先校验、任务分支和干净回滚
  - 工作流状态模型：16 个无真实 Agent 副作用的流程用例

### 前端测试
- 单元测试框架：Vitest + happy-dom
- 测试数量：125 个
- 覆盖模块：
  - format.ts（时间、数字格式化）：9 个
  - status.ts（状态标签、类型，含 awaiting_acceptance/approved/failed）：8 个
  - ReviewPanel（审查面板、决策状态、comment 输入）：11 个
  - TaskTimeline（时间线）：8 个
  - PlanDiff（方案对比）：9 个
  - useTaskApi（API composable）：16 个
  - ExecutionProcessPanel（执行证据与 invocation 展示）：5 个
  - AgentConfigPanel（任务级配置继承）：1 个
- E2E 框架：Playwright
- 测试文件：`frontend/e2e/v5-task-flow.spec.ts`
- 测试数量：9 个
- 覆盖：页面加载、任务创建、状态动作、聊天输入、移动端主从导航、精确删除、设置/健康检查、动态限制与任务监控、导入授权降权
- 数据隔离：专用 `*_e2e` 数据库、专用端口、唯一任务夹具、按任务 ID 清理；共享服务与数据库固定单 worker 串行运行

### P1 数据与集成门禁

- 真实 MySQL + 临时 Git + 假 Codex 集成：26/26 passed；完整门禁连续两轮 52/52
- 可信内核：140/140 passed；policy coverage lines 96.30%、branches 93.42%、functions 97.22%
- N-2：fresh、schema 13、14、20 → 24 passed，并覆盖中断 DDL 重放
- 任务摘要 benchmark：10,000 条消息 + 100 MiB artifact，50 samples，p95 20.0517 ms
- 本机隔离恢复夹具：RPO 0.000269 h、RTO 0.0698 min；不得表述为月度生产恢复结果

### Smoke 测试
- 文件：根目录 Playwright 配置
- 覆盖：页面加载、API 健康检查、任务 API

## 版本历史

- **V5.6**（当前）— 无损上下文与调用可观测性
  - A/B/C 单次输入输出字符上限和任务字段上限均由设置页动态配置
  - 默认采用大容量上限，角色间上下文完整传递；超限明确失败，不做静默截断
  - reviewer 不设固定 issue/suggestion 条数上限，格式修复不得删除或压缩原始意见
  - `agent_invocations` 按 task/run/iteration/role 记录字符、字节、Token、耗时、状态与 Prompt 哈希
  - 运行监控页展示方案/执行轮次、各角色统计、来源到目标的调用明细
  - 启动恢复会取消遗留 running span，监控写入失败不污染 Agent 主流程

- **V5.5** — 控制面可靠性加固
  - Agent 子进程树终止、任务级 Adapter 生命周期和取消状态持久化
  - 原子状态转换、任务/项目运行租约、启动恢复和迁移 fail-closed
  - 人工审查持久暂停与显式恢复，`deferred` 继续阻断
  - 基准祖先校验、已提交/未提交/未跟踪证据、结构化验证结果
  - 全局配置继承、模型配置、显式真实推理探测和只读 reviewer
  - 隔离浏览器 E2E：专用数据库与端口，7/7 通过

- **V5.4** — 严格分支模式 + 可靠性闭环
  - 严格分支模式：git-service（execFileSync 防注入）、baseCommit 记录、ai-task/{id} 分支、并发锁、脏状态阻断、commit/rollback API
  - 状态机完善：新增 approved、awaiting_acceptance、failed 状态；AI 收敛 → awaiting_acceptance → 人工验收 → completed
  - Agent 配置生命周期：方案审查、A 决策、B/C 执行审查全部接入任务级 Agent 配置覆盖
  - 审查决策闭环：ReviewPanel 决策状态 + comment 输入 + 采纳/拒绝/稍后/待决策统计
  - 执行可靠性：A 失败不再进入 B/C 审查、审查失败不算收敛、异常自动落 failed、连续失败中止
  - Verification Profile：项目级验证矩阵（npm test/pytest/go test/cargo test 自动检测 + 自定义命令）
  - Run Detail 页面：时间线+卡片展示每轮执行详情
  - 分拆重试：继续修复 / 回滚后重试 / 干净重试 三种语义
  - 任务级 Agent 配置 UI：AgentConfigPanel（provider/model/cliPath/enabled 覆盖）
  - Agent 健康检查 UI：SettingsView CLI 可执行状态、响应时间、显式推理认证、系统统计
  - 前端 API 层统一：commitTask/rollbackTask/reviewDecision/getTaskRuns 收入 useTaskApi
  - 前端 E2E：初始 12 个共享数据用例（已在 V5.5 替换）
  - 测试：后端与前端单元测试
  - Lint：0 errors

- **V5.3** — 功能完善与测试加固
  - P0 修复：query 类型错误、isExecuting 误判
  - P1 修复：Agent 配置从 DB 加载、证据包增强、进程隔离
  - 新功能：task_runs 运行实例、review-decision API、任务导出/导入、任务搜索、Agent 配置 UI
  - 组件：ReviewPanel、TaskTimeline、PlanDiff、TokenCostTrend
  - 测试：后端 151 个、前端 58 个

- **V5.2** — 代码质量与安全加固
- **V5.1** — 生产就绪改进
- **V5.0** — 多模型协作开发平台
- **V1-V4** — 历史版本：see [docs/V1-V4-VERSIONS.md](docs/V1-V4-VERSIONS.md)

## 当前质量基线

| 指标 | 值 |
|------|----|
| 后端测试 | 512 passed |
| 前端测试 | 125 passed |
| 后端 build | ✅ 通过 |
| 前端 build | ✅ 通过 |
| E2E (isolated) | 9/9 passed |
| Trusted-kernel | 140/140；policy coverage lines 96.30% / branches 93.42% / functions 97.22% |
| MySQL + Git + fake Codex/P1 integration | 26/26 passed；连续两轮 52/52 |
| N-2 migration | fresh、schema 13、14、20 → 24 passed；中断 DDL 可重放 |
| Task summary benchmark | 10,000 messages + 100 MiB artifact；50 samples；p95 20.0517 ms（本机合成负载） |
| Isolated restore drill | RPO 0.000269 h / RTO 0.0698 min（本机小型夹具） |
| Windows containment chaos | 100/100 passed；p95 72.97ms / p99 79.51ms |
| 任务状态数 | 9（planning → plan_ready → approved → executing → reviewing → awaiting_acceptance → completed / failed / cancelled） |
| 数据库表 | 27 个业务/证据/运维表，另有 `schema_migrations` ledger |
| API V1 端点 | 55（另有 `/api/health` 与 readiness） |
