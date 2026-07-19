# AGENTS.md

本文件为在本仓库中工作的 AI Agent 提供约束。完整设计见 [CLAUDE.md](CLAUDE.md)。

## 项目定位

AI-Factory Manager 是本地 AI 开发控制台，不重复实现 Agent Harness。它编排 A (Claude Code + DeepSeek V4 Pro)、B (Codex + GPT-5.5)、C (CodeWhale + DeepSeek V4 Pro)，负责方案循环、执行循环、证据、人工决策、严格分支、失败恢复和审计记录。

- A 是默认主力执行者。
- B 是次主力，也可按任务切换为主力；新库默认模型为 `gpt-5.5`。
- C 是非主力 reviewer；新库默认模型为 `deepseek-v4-pro`。

## 常用命令

后端（`backend/`）：

```bash
npm install
npm run dev
npm test
npm run build
npm start
```

前端（`frontend/`）：

```bash
npm install
npm run dev
npm test
npm run build
npm run test:e2e
```

根目录：

```bash
npm run lint
npm run lint:fix
npm run format
```

`frontend/npm run test:e2e` 使用专用端口 `3101/5174`，并重建名称以 `_e2e` 结尾的隔离数据库。默认从 `AI_FACTORY_MYSQL_DATABASE` 派生 `${database}_e2e`，绝不能改成业务数据库名。

## 工作流

1. A 生成方案，B/C 以只读模式审查，A 参考但不盲从意见并继续迭代。
2. 人工批准最终方案后才可执行；`plan_ready` 不允许绕过批准直接执行。
3. A 在任务分支实现；修复轮不得自行运行构建或测试，统一由控制面在 A 返回后执行 Verification Profile。
4. B/C 以只读沙箱审查真实 diff、未跟踪文件和控制面验证结果。结构化 `verificationResults` 是测试状态的权威证据，不能因 A 或 reviewer 未自行重跑而改写为“未经验证”。
5. 人工模式发现审查问题时，任务持久化为 `reviewing`，对应 `task_runs` 记录为 `paused`。
6. 当前暂停 run 的全部非验证问题必须明确 `adopted` 或 `rejected`；`deferred` 仍是未决，不能恢复。人工 decision comment 优先于 reviewer 原始 suggestion。
7. 人工执行指导必须持久化并按 reviewer 快照生效；审查期间出现更新时，本轮结果失效，禁止用旧快照收敛。
8. AI 收敛后进入 `awaiting_acceptance`。人工可要求继续修改，也可验收进入 `completed`。

状态主链：

```text
planning -> plan_ready -> approved -> executing
                                      -> reviewing -> executing
                                      -> awaiting_acceptance -> completed
                                      -> failed / cancelled
```

## 严格分支模式

- 当前默认是严格分支，不使用 worktree。
- 执行任务必须绑定现有 Git 仓库；非 Git 项目直接阻止执行。
- 基础工作区必须干净，记录 `baseCommit` 后创建或验证 `ai-task/{taskId}`。
- 当前分支必须包含记录的 `baseCommit`，不能只检查分支名称。
- 同一进程内，同一任务和同一规范化 `projectPath` 同时只允许一个活跃运行。
- rollback 是显式破坏性操作，要求确认并清理任务产生的未跟踪文件。
- retry 保留历史运行、执行版本和审查记录，不得通过清空 JSON 伪造新任务。
- worktree 仅作为未来多任务并行隔离选项，不是当前默认方案。

## Agent 约束

- Agent 通过 CLI 调用：`claude`、`codex`、`codewhale`。
- B/C 方案和代码审查必须传 `readOnly: true`。
- 只读不等于禁用读取工具；CodeWhale 使用 `--auto` 配合 `--sandbox-mode read-only`。
- Codex 必须使用 `--json --ephemeral`，按 JSONL 事件读取最终消息、精确 Token 和结构化错误。
- Claude writable 使用 `permission-mode auto`；只读调用使用 `dontAsk`，仅开放 `Read,Glob,Grep`，且不持久化或复用会话。不要使用会触发外部计划文件和 `ExitPlanMode` 协议的 `plan` 模式。
- 子进程必须按 `taskId` 跟踪；停止任务时终止完整子进程树并取消活跃 run。
- 任务配置默认 `inheritGlobal: true`；只有显式覆盖才创建任务级 Adapter。
- 设置持久化失败时不得先修改内存配置，也不得报告保存成功。
- 真实推理探测只能由用户显式触发，不能在普通健康检查中产生模型费用。
- 代码审查 JSON 的字符串值不得包含未转义的 ASCII 双引号；需要引用文本时使用中文引号或正确转义，输出前按 `JSON.parse` 语义自检。

## 证据与验证

- 证据基于 `baseCommit` 到当前工作区，必须包含已提交、未提交和未跟踪文件。
- 验证命令解析为 executable + argv，禁止 shell 运算符和重定向。
- 验证命令必须异步、串行并按任务跟踪；停止任务或关闭服务时终止完整验证进程树。
- Verification Profile 读取或解析失败属于 required gate 失败，不能 fail-open。
- 每轮验证结果持久化到 `execution_versions.verificationResults`，包含命令、通过状态、输出、耗时和 required。
- reviewer prompt 必须把控制面独立验证摘要放在执行报告之前，并明确其证据优先级。
- 至少一个 reviewer 成功且所有成功 reviewer 无问题，才允许审查收敛；全部禁用、跳过或失败不能收敛。
- 代码审查必须输出通过字段校验的结构化 JSON；禁止关键词猜测，格式无效按 reviewer 失败处理并阻止收敛。

## 数据与实时更新

- MySQL 任务 ID 为自增 BIGINT，数据库、API 和前端全链路使用字符串，避免精度丢失。
- 消息、方案、执行版本、审查和 Token 使用量存为 JSON；并发写必须经过任务锁或原子 SQL。
- 普通消息使用 `task:message-added` 增量推送，不要在每条消息后再广播完整任务快照。
- 服务启动迁移失败必须退出；遗留 running run 必须恢复为 cancelled，并保留恢复消息。

## 当前质量基线

- 后端：190 tests passed
- 前端：60 tests passed
- 隔离浏览器 E2E：8 tests passed
- 后端与前端 production build：通过

## 剩余边界

1. 真 A/B/C 全流程会消耗真实模型额度并修改目标仓库，应在明确授权的测试仓库中人工触发。2026-07-15 已在 `zay-test-spring-boot` 完成 Task 13 真全流程验收。
2. Windows 进程树终止仍应升级为 Job Object 等 OS 级 containment，并增加区别于总超时的无进展/心跳超时。
3. reviewer 格式失败目前会阻止收敛，但会进入下一次完整执行轮；应增加只重试失败 reviewer 的路径，避免 A 空跑和重复验证。
4. Verification Profile 仍需一等的基线差分/waiver 证据与结构化允许/禁止路径策略。
5. `currentAgent` 仍只是列表状态提示；精确并发状态以 active invocation spans 为准。
6. 项目定位是本地单实例；若未来支持多实例部署，需要把进程内 project lease 升级为数据库分布式租约。
7. 多项目并行或高风险自动执行增长后，再评估可选 worktree 模式。
