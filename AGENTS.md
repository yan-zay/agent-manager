# AGENTS.md

本文件为在本仓库中工作的 AI Agent 提供约束。完整设计见 [CLAUDE.md](CLAUDE.md)，产品目标、优先级、阶段门禁和 no-go 见 [产品与工程路线图](docs/PRODUCT-ROADMAP.md)；工程证据与仍待外部实证项见 [P0 验收报告](docs/P0-ACCEPTANCE-REPORT.md)、[P1 验收报告](docs/P1-ACCEPTANCE-REPORT.md)和[长期目标工程底座验收报告](docs/LONG-TERM-ACCEPTANCE-REPORT.md)。整体方向见[当前项目总结](docs/CURRENT-PROJECT-SUMMARY.md)，DeepSeek Harness 的边界见[专项调研](docs/DEEPSEEK-HARNESS-RESEARCH.md)。

## 项目定位

AI-Factory Manager 是本地优先、跨 Harness、证据驱动、策略控制的 AI 代码变更保证与草稿交付控制面，不重复实现 Agent Harness。它编排 A/B/C 三个默认策略角色，负责方案循环、执行授权、证据、验证、审查、人工决策、严格分支、失败恢复和审计记录。

- A 默认使用 Codex + `gpt-5.6-sol`、`xhigh` 推理强度和 `fast`（快速）服务等级，是主力方案/执行者。
- B/C 默认均使用 Codex + `gpt-5.6-terra`、`xhigh` 推理强度和 `default`（标准）服务等级，是相互独立的只读 reviewer。
- Claude Code 和 CodeWhale 保留为显式可选 Provider，不是新安装默认值。A/B/C 仍可在全局设置或任务级配置中显式切换 Provider、模型和运行参数。
- DeepSeek Harness 仅是 `contract-incomplete-preview` 候选，`registered=false`、`selectable=false`；不得为它创建可执行 factory、在 A/B/C 选择器中启用或触发自动安装。
- 长期工程底座不等于长期产品总验收完成：持久任务级 scheduler、外部 SCM publish、团队和多实例部署仍未开放。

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
2. 默认任务必须人工批准最终方案后才可执行。创建任务时可显式开启“无需人工批准直接执行方案”（兼容字段 `autoExecute=true`）；该模式默认关闭，后端强制主动风险确认，并按版本化风险策略在创建及写入 admission 重评估，高风险结果必须回到人工批准。授权持久化并以 SHA-256 绑定最终方案。方案达到最大轮次仍未收敛时也会使用最新候选方案继续开发；导入和模板不得继承或隐式开启开关、历史批准或验证豁免。
3. A 在任务分支实现；修复轮不得自行运行构建或测试，统一由控制面在 A 返回后执行 Verification Profile。
4. B/C 以只读沙箱审查真实 diff、未跟踪文件和控制面验证结果。结构化 `verificationResults` 是测试状态的权威证据，不能因 A 或 reviewer 未自行重跑而改写为“未经验证”。
5. 人工模式发现审查问题时，任务持久化为 `reviewing`，对应 `task_runs` 记录为 `paused`。
6. 当前暂停 run 的全部非验证问题必须明确 `adopted` 或 `rejected`；`deferred` 仍是未决，不能恢复。人工 decision comment 优先于 reviewer 原始 suggestion。
7. 人工执行指导必须持久化并按 reviewer 快照生效；审查期间出现更新时，本轮结果失效，禁止用旧快照收敛。
8. `direct_execution` 只免方案执行前的交互式批准，不免严格分支、验证、B/C 审查或最终验收。AI 收敛后统一进入 `awaiting_acceptance`；只有人工验收才能进入 `completed`。

状态主链：

```text
planning -> plan_ready -> approved -> executing
                    `---------------> executing（显式无人值守模式）

executing -> reviewing -> executing
executing -> awaiting_acceptance -> completed
executing -> failed / cancelled
```

## 工作区与 Git 模式

- 当前默认是严格分支；`worktree` 是任务创建时显式选择的可选隔离模式，不得成为模板或全局隐式默认。
- 执行任务必须绑定现有 Git 仓库；非 Git 项目直接阻止执行。
- 基础工作区必须干净，记录 `baseCommit` 后创建或验证 `ai-task/{taskId}`。
- 当前分支必须包含记录的 `baseCommit`，不能只检查分支名称。
- 严格分支下同一规范化 `projectPath` 同时只允许一个活跃写运行；托管 worktree 以其独立规范化路径获取 lease，允许同源仓库任务隔离并行。
- rollback 是显式破坏性操作，要求确认并清理任务产生的未跟踪文件。
- retry 保留历史运行、执行版本和审查记录，不得通过清空 JSON 伪造新任务。
- 托管 worktree 必须验证受控根目录、精确路径 hash、任务分支、`baseCommit`、生命周期和磁盘预算；活跃 run 禁止清理，脏现场需要二次显式确认，超预算只能拒绝新建，不能破坏旧现场。

## Agent 约束

- 默认 A/B/C 均通过 Codex CLI 调用；A 使用 `workspace-write`，B/C 方案和代码审查必须传 `readOnly: true`。
- Codex 必须使用 `--json --ephemeral`，按 JSONL 事件读取最终消息、精确 Token 和结构化错误；三个角色不得复用会话。
- 显式选择 CodeWhale 时，只读不等于禁用读取工具，使用 `--auto` 配合 `--sandbox-mode read-only`。
- 显式选择 Claude Code 时，writable 使用 `permission-mode auto`；只读调用使用 `dontAsk`，仅开放 `Read,Glob,Grep`，且不持久化或复用会话。不要使用会触发外部计划文件和 `ExitPlanMode` 协议的 `plan` 模式。
- 子进程必须按 `taskId` 跟踪；停止任务时终止完整子进程树并取消活跃 run。
- 任务配置默认 `inheritGlobal: true`；只有显式覆盖才创建任务级 Adapter。
- 设置持久化失败时不得先修改内存配置，也不得报告保存成功。
- `autoExecute=true` 当前表示任务级无人值守模式；不得由全局默认、导入或模板隐式开启，也不得在活跃 run 中切换。每个写 run 必须引用与当前方案和策略兼容的持久授权。
- 真实推理探测只能由用户显式触发，不能在普通健康检查中产生模型费用。
- 代码审查 JSON 的字符串值不得包含未转义的 ASCII 双引号；需要引用文本时使用中文引号或正确转义，输出前按 `JSON.parse` 语义自检。
- Provider 必须通过版本化 capability manifest 和角色契约；注册只允许编译进进程的 adapter，候选评估记录不得成为可执行注册或改变既有 A/B/C 配置。
- Agent/Verification 子进程使用显式最小环境，不得默认继承整个 `process.env` 或把数据库、控制令牌、其他 Provider 密钥传给子进程。

## 证据与验证

- 证据基于 `baseCommit` 到当前工作区，必须包含已提交、未提交和未跟踪文件。
- 验证命令解析为 executable + argv，禁止 shell 运算符和重定向。
- 验证命令必须异步、串行并按任务跟踪；停止任务或关闭服务时终止完整验证进程树。
- Verification Profile 读取或解析失败属于 required gate 失败，不能 fail-open。
- 每轮验证结果持久化到 `execution_versions.verificationResults`，包含命令、通过状态、输出、耗时和 required。
- Verification baseline 必须绑定 base commit、profile hash/version、命令、workspace snapshot 和输出证据；新增失败、历史失败及交互/环境阻塞按结构化分类，比较证据必须可离线复算。
- waiver 必须持久化 actor、reason、批准时间、expiry 和最小 `verification-coverage + profileSha256` scope；过期或 profile 变化立即失效，且不能绕过路径 deny、reviewer 或最终验收。
- reviewer prompt 必须把控制面独立验证摘要放在执行报告之前，并明确其证据优先级。
- 至少启用一个 reviewer，且所有启用 reviewer 都必须成功并无阻断问题，才允许审查收敛；禁用、跳过或失败不能被当成成功。
- 代码审查必须输出通过字段校验的结构化 JSON；禁止关键词猜测，格式无效按 reviewer 失败处理并阻止收敛。
- 任务依赖只在上游真实 `completed` 时满足，并在写 run admission 中同事务重验；readiness 不等于持久调度，不得隐式自动启动任务。
- 可复用上游证据只接受声明依赖中的本机已验收任务，作用域固定为 `context_only`；不得继承执行授权、Verification waiver、reviewer 结论或人工验收。

## 数据与实时更新

- MySQL 任务 ID 为自增 BIGINT，数据库、API 和前端全链路使用字符串，避免精度丢失。
- 新任务的消息、方案、执行版本和审查写入追加式 `task_history_records`；大 payload 进入内容寻址 artifact store，读取和导出必须校验 SHA-256。旧任务只允许通过受控迁移/回滚路径处理。
- 导入必须单事务、坏包零落库，并将外部原件标为 `imported_untrusted`；不得从导入恢复本机授权或 waiver。
- artifact GC 默认使用可恢复 trash，永久清理要求离线显式确认；恢复必须写入全新数据库和 artifact 目录，禁止覆盖已有目标。
- 普通消息使用 `task:message-added` 增量推送，不要在每条消息后再广播完整任务快照。
- 服务启动迁移失败必须退出；遗留 running run 必须恢复为 cancelled，并保留恢复消息。
- Governance pack 导入一律标记 `imported_untrusted` 且只作为候选；激活必须绑定 manifest/impact hash，策略放宽需二次确认，不能携带授权、waiver 或 secret。
- Draft delivery 当前只允许本地 preview、prepared request 和短期授权；`publish=false`，禁止把本地记录描述为已 push/已创建 PR/MR，也禁止实现自动 merge。
- 部署能力当前只支持 `local_single_instance`；team 与 multi-instance 必须继续 fail-closed，直至 RBAC、secret manager、分布式 writer fencing 和网络分区混沌门禁完成。

## 当前质量基线

- 后端：512 tests passed
- 前端：125 tests passed
- 隔离浏览器 E2E：9 tests passed
- 可信内核：140/140；策略覆盖 lines 96.30%、branches 93.42%、functions 97.22%
- 真实 MySQL + Git + 假 Codex/P1 数据/worktree 集成：26 tests passed；完整门禁连续两轮 52/52
- N-2：fresh、schema 13、14、20 均成功升级到 24，并覆盖中断 DDL 重放
- 任务摘要 benchmark：10,000 messages + 100 MiB artifact，50 samples，p95 20.0517ms（本机合成负载）
- 隔离恢复演练：RPO 0.000269h、RTO 0.0698min（本机小型夹具，不代表月度生产结果）
- Windows 原生 containment 混沌：100/100 passed，p95 72.97ms、p99 79.51ms
- 后端与前端 production build：通过

## 剩余边界

1. 真 A/B/C 全流程会消耗真实模型额度并修改目标仓库，应在明确授权的测试仓库中人工触发。2026-07-15 已在 `zay-test-spring-boot` 完成 Task 13 真全流程验收。
2. Windows 已使用 suspended start + 原生 Job Object（KILL_ON_JOB_CLOSE、进程数和内存上限）及当前 SID 私有 ACL；`taskkill /T /F` 仅为可信 runner 的升级回退。该边界仍不能隔离同一 Windows 用户 SID 下的恶意进程。
3. reviewer-only retry、稳定 fingerprint、问题生命周期和效率指标已实现；仍需用真实任务量化人工决策/调用下降与误合并率，不能把计数器存在当成目标降幅已达成。
4. Verification 基线差分、最小 scope/expiry waiver 和结构化 allow/deny 已实现；最终 checkpoint 与人工验收都会在事务内锁定并复算当前 Profile，旧 PASS/waiver 在 profile 漂移后 fail-closed；Profile key 使用规范化源仓库身份，worktree 仅作为自动检测和命令 cwd；仍需真实多语言仓库扩充分类准确性样本。
5. `currentAgent` 仍只是列表状态提示；精确并发状态以 active invocation spans 为准。
6. task/project 的数据库持久 lease、heartbeat、expiry takeover 与 BIGINT fencing 已实现；产品仍定位本地单实例。未来多实例部署仍需 RBAC、secret 管理和跨进程/网络混沌验收。
7. 任务历史正规化、内容寻址 artifact、GC/保留、备份和非覆盖恢复已实现；schema v3 导出强制 history v1 并在一致事务快照读取物化集合与不可变账本；导出/备份尚无外部签名，且一次本机恢复夹具不构成月度生产 RPO/RTO 证据。
8. 可选 worktree 已实现并保持 opt-in；创建与清理的文件系统/数据库崩溃窗口均可恢复，缺失受管路径只有在无活跃 run/lease 时才归一为 removed；启动与周期 run-recovery 后都会再次收敛 worktree，因此过期 writer 不要求第二次重启；只有真实同项目并行或现场保留需求出现后，才能量化长期磁盘占用和清理体验。
9. P0 工程实现和本地门禁已完成；产品总门禁尚缺 GitHub 上连续 30 次 Linux+Windows CI 和新增 30 个明确授权真 Agent 任务的成功率/零事故证据。无人值守仍不得成为默认策略。
10. P1 工程门禁已完成，但 ≥98% 成功率、100% 恢复、人工决策/模型调用/模板耗时降幅、95% 根因追踪率和月度生产恢复指标均缺真实样本；不得宣称 P1 产品总验收已完成。
