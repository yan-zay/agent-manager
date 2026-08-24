# DeepSeek Harness 技术调研与接入决策

> 调研结论日期：2026-08-24
>
> 官方代码快照：[`dsh-v0.1.1-rc.2` / `b150a551b8d465e31e418e1b2eaf5e79bbb7d28e`](https://github.com/deepseek-ai/deepseek-harness/commit/b150a551b8d465e31e418e1b2eaf5e79bbb7d28e)
>
> 官方发布：[`dsh-v0.1.1-rc.2`](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.2)（2026-08-21，Pre-release）
>
> 研究范围：只使用 `deepseek-ai/deepseek-harness` 官方仓库、发布说明、文档与该快照源码；未把社区文章、演示热度或二手评测作为能力证据。

## 1. 执行结论

DeepSeek Harness 进一步证明了本项目现有定位是对的：**不要重复实现 Agent Harness，应成为位于 Harness 之外的 AI 代码变更保证、证据、决策与草稿交付控制面。**未来方向不需要推翻，但需要进一步收窄边界：

1. 把 Codex、Claude Code、DeepSeek Harness 及未来其他执行器统一视为可替换的 Harness Provider；A/B/C 是默认策略模板，不是产品本体。
2. 把执行循环、模型适配、工具注册、会话 UI、上下文压缩和子 Agent 运行交给 Harness；本项目不再复制这些低差异能力。
3. 把方案授权、任务依赖、严格 Git 边界、独立取证、Verification Profile、B/C 结构化审查、预算、恢复、最终人工验收和草稿交付保留在 Harness 进程之外。Provider 日志只能作为输入证据，不能成为放行自己的权威证据。
4. DeepSeek Harness 当前只能列为**实验候选**，不能写成已集成或生产可用。`rc.2` 的官方 README 仍标注 Developer Preview 并明确会发生兼容性破坏；从 `rc.8` 到 `rc.1/rc.2` 两天内连续发生安全修复与多模态传输演进，也说明上游仍处于高速预览迭代。[官方 README](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/README.md)、[rc.1 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.1)、[rc.2 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.2)
5. 当前不应让 DeepSeek Harness 承担 A 的写执行。研究到的官方自动化接口没有同时闭合本项目要求的精确 Token、结构化错误、任务级取消、完整进程树退出和可证明只读等契约；只有通过下文的只读 conformance 门禁后，才可评估 reviewer 候选。

因此，建议的最终产品不是“更多 Agent 的聊天台”，也不使用任何外部项目的商标命名，而是：

> **本地优先、跨 Harness 的 AI 代码变更保证与交付控制面：把一次 Agent 修改变成授权明确、证据可复算、门禁可解释、失败可恢复、最终由人验收的变更包。**

## 2. 快照与成熟度

| 项目         | 固定事实                                                                                                                               | 对本项目的含义                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 版本         | 根包为 `0.1.1-rc.2`；官方发布页标记 Pre-release，release commit 为 `b150a55`                                                           | 只能固定 release tag/commit 做实验，不能跟随浮动 tag、`master` 或未锁定的 npm range               |
| 官方状态     | README 明确标记 Developer Preview，并警告存在 compatibility-breaking changes                                                           | 任何 Adapter 都必须具备版本探测、拒绝未知版本和升级重跑 conformance 的能力                        |
| 运行时       | 根包要求 Node `^22.19.0` 或 `>=24.0.0`                                                                                                 | 不能假设与本项目当前 Node 运行时天然兼容；宜使用独立子进程或独立运行时封装                        |
| 许可证       | 官方仓库根许可证为 MIT                                                                                                                 | 允许评估、适配和复用，但仍需保留许可证并单独审查第三方依赖闭包                                    |
| 最新发布变化 | `rc.1` 修复 Bubblewrap `/proc/<pid>/root` 绕过并加入 DeepSeek 视觉模型；`rc.2` 优先用 Files API 上传及复用图像，并按模型要求预处理图像 | 两天内连续安全与协议/传输变化，说明维护响应快，同时也证明仍需固定版本、版本拒绝和逐版 conformance |

来源：[根 `package.json`](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/package.json)、[MIT License](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/LICENSE)、[rc.1 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.1)、[rc.2 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.2)。

本报告没有执行付费真模型、真实写仓库、真实插件安装或公开网络部署，也没有复用官方项目的性能结论。下面对安全性和兼容性的判断，只覆盖固定快照中可由官方文档与源码契约证明的范围。

### 2.1 从 `rc.8` 到 `rc.2` 的关键边界复核

| 复核面        | `dsh-v0.1.1-rc.2` 固定源码结论                                                                                                  | 对候选状态的影响                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 架构          | “everything is a plugin”、无 privileged core、Profile/Bundle 分层、event-sourced Session 与 capability seam 均仍成立            | 继续采用进程外保证内核，不把授权与放行权交给可替换插件树                      |
| SDK protocol  | `session/prompt` 仍只是 durable enqueue receipt；仍无协议版本协商、cancel、session-close                                        | 写 Provider 契约仍未闭合，未知版本必须拒绝                                    |
| Sandbox       | `rc.1` 已修复 `/proc/<pid>/root` 逃逸；但模式仍只治理文件效果，network/process 不在词汇内，Windows/旧 Landlock 仍可能 `partial` | 不把旧漏洞写成当前漏洞；也不因单点修复把 `read-only` 声明提升为已证明的强隔离 |
| Agent Teams   | durable roster/mailbox/task DAG 仍在；成员仍单进程共享 checkout，`writeScopes` 仍是 advisory，mailbox 仍非跨进程 exactly-once   | 不能替代项目 writer lease、worktree、fencing 或控制面 DAG                     |
| Workflow      | worker thread、并发/总量上限、取消与 bounded disposal 仍在；`node:vm` 明确仍非安全边界                                          | 只作为 Harness 内编排能力，不作为敌对脚本沙箱或持久任务调度器                 |
| `rc.2` 新变化 | DeepSeek Adapter 优先通过 Files API 上传并复用图像，同时按模型要求缩放与转换格式                                                | 是模型/附件传输能力演进，不补齐 usage、取消、只读证据或交付门禁               |

固定证据：[架构](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/architecture.md)、[SDK protocol](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/sdk/protocol/README.md)、[Sandbox](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/sandbox.md)、[Agent Teams](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/experimental/agent-team/README.md)、[Workflow worker](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/workflow/workflow-worker-thread/README.md)、[rc.1 修复说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.1)、[rc.2 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.2)。

## 3. 官方定位与架构

### 3.1 “Everything is a Plugin”

DeepSeek Harness 是开源 Agent Harness，底层使用 Cordis。其架构没有不可替换的特权核心：模型 Adapter、工具注册表、Session log、Agent loop 等都是插件；插件向共享 Context 注册 service、typed event 和可撤销 effect。运行实例由 Profile、Bundle、用户 patch 和命令行 overlay 逐层组成，后层可替换前层配置。[官方架构说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/architecture.md)

这套设计适合快速组合 Harness 能力，但对本项目有一个关键推论：**如果保证内核也作为同一棵插件树中的普通插件运行，它就可能被配置替换、卸载或绕开。**因此，授权、Git 快照、验证、审查和最终验收必须由外部控制面独立持有；Harness 只获得一次运行所需的最小能力和短期授权。

### 3.2 Profile、Bundle 与 capability seam

- Profile 是某次运行的组合，记录 Bundle、外部插件和自己的 `cordis.patch.yml`。
- Bundle 是配置层的分发单元；基础 Bundle 提供模型、工具、持久化、sandbox、approval、credentials 等能力，Web 与 headless 再叠加不同入口。
- Capability seam 由 Service Definition、Provider、Consumer 三个角色构成，可整体替换文件系统、子进程、模型或 subagent 实现。

这些机制非常适合作为 Harness 内部扩展模型，但它们不等价于本项目的 Provider 合约。后者需要描述一个外部执行器是否能满足角色、只读/可写、精确使用量、结构化错误、任务级取消和进程处置等控制面不变量，而不是描述 Harness 内部某个插件是否能注册成功。

### 3.3 Session 与事件

官方 Session 是 typed `SessionEvent` 的 append-only、event-sourced log；模型历史从日志派生而不是另存一份。架构明确提出“Model-visible means logged”，即进入模型请求的输入应能从日志重建；turn、step、消息、工具调用和结果都可形成持久事件。[Session 文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/session.md)、[架构说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/architecture.md)

这对可观测性和复现上下文很有价值，但不能替代本项目的交付证据：

- Session event 证明 Harness 记录了什么，不独立证明工作区最终有什么；
- Agent/工具报告的“已测试”不等于控制面 Verification Profile 的 required PASS；
- Harness 内部 approval 不等于绑定最终方案哈希和风险策略的执行授权；
- Session fork/compaction/persistence 格式也不能替代 `baseCommit -> workspace snapshot` 的 Git 证据。

正确关系应为：`Harness Session/事件 -> Provider 原始证据 -> 控制面标准化 invocation span -> 独立 Git/验证/reviewer/验收证据`。

## 4. 关键子系统的事实与边界

### 4.1 Approval：单次动作许可，不是交付授权链

官方 approval seam 对一个具体动作返回封闭结果：`allowed-once`、`rejected`、`cancelled` 或 `unavailable`，只有 `allowed-once` 放行；缺失、异常或不合规的 answerer 都归一为 `unavailable` 并 fail-closed。Session policy 只有 `ask` 与 `never`，其中 `never` 是确定拒绝而不是无人值守放行。每次 ask/decision 会写入 Session audit pair。[Approval 文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/approval.md)

它值得借鉴的是封闭 outcome、一次性许可和 fail-closed；不能直接映射为本项目的 `direct_execution`：

| DeepSeek Harness approval           | 本项目授权                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------- |
| 决定一个 tool/action 是否执行一次   | 决定某个最终方案、策略版本和工作区是否可进入写 run                            |
| 绑定 agent、tool、call id 与 reason | 绑定 task、actor、risk consent、plan SHA-256、snapshot/profile、expiry 与 run |
| Session 内的 asked/decided 事件     | 控制面数据库事务、追加式审计与 writer boundary                                |
| 不负责最终交付验收                  | AI 收敛后仍必须由人从 `awaiting_acceptance` 验收                              |

接入时，Harness approval 只能进一步收紧权限，不能扩大控制面的 grant，更不能把 Harness 的 `allowed-once` 当成方案授权或最终验收。

### 4.2 Sandbox：只描述文件效果，不能被宣传为完整隔离

官方 `SandboxMode` 为 `read-only | workspace-write | danger-full-access`，但文档明确说该词汇只治理 filesystem effects，network 和 process visibility 不在范围内。Linux 可使用 bwrap/Landlock、macOS 使用 Seatbelt、Windows 使用 ACL restricted token；enforcement 会报告 `full` 或 `partial`，旧 Landlock 与 Windows ACL 的部分边界属于 `partial`。受限模式找不到可用 backend 时应 fail-closed，而不是静默无沙箱运行。[Sandbox 文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/sandbox.md)

安全时间线需要准确区分“历史漏洞”与“当前快照”：官方 `rc.1` 发布说明确认修复了受限进程经 Bubblewrap `/proc/<pid>/root` 绕过限制的问题，`rc.2` 已包含该修复。因此本文**不把这个已修复问题描述为 `rc.2` 当前存在的漏洞**。但修复在 `rc.8` 后两天内进入新的预发布版本，本身说明上游仍在快速安全加固期；每次版本升级仍必须重新做 sandbox 负向 conformance，不能把一次修复外推为完整隔离保证。[rc.1 官方修复说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.1)

接入结论：

- `read-only` 是 Provider 声明，不是本项目可直接信任的事实；conformance 必须对 tracked、untracked、Git metadata、符号链接/硬链接、临时目录和进程后代进行负向测试。
- `partial` 不能满足 reviewer 的强只读契约；要么拒绝，要么再套一层由控制面掌握的只读文件系统/容器边界。
- 网络、外部凭据和同一 OS 身份下的其他进程必须由控制面另行治理。
- A 的写权限仍必须受严格分支/worktree、snapshot、路径 deny 和 writer lease 约束，不能只依赖 Harness sandbox mode。

### 4.3 插件与信任边界

DeepSeek Harness 同时支持静态 Bundle/Profile 和模型定义的动态 Cordis package。动态 host half 在 `node:vm` 中运行，但官方明确说明 vm 不是安全边界，应把动态 package 当成 bash 权限；它声明的 service 可以触达 live runtime。`vmTimeoutMs` 只约束同步求值，异步代码可越过该时限。[动态 host runner 文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/extensions/cordis-host-runner/README.md)

通过 Git 安装插件还可能执行依赖包的 `prepare`。官方教程明确指出该代码在 Agent sandbox 之外、安装时以宿主权限运行，要求只信任源码并固定 commit。[插件发布与安装文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/user/develop/basic/publish.md)

生产候选 Profile 因此必须：

1. 使用固定 commit、固定 lockfile 和离线可复核的最小 Bundle 清单；
2. 禁止运行时安装插件、禁止未审计 `prepare`、禁止浮动 Git/npm 依赖；
3. 禁用动态 Cordis package、workflow 和实验性 Agent Teams；
4. 对实际 `--dump-config` 结果做哈希并写入 invocation evidence；
5. 让 Harness 子进程只能收到 Provider 明确需要的敏感环境变量，不能继承数据库、控制面 Token 或其他 Provider 密钥。

### 4.4 Web 与 credentials

Web Server 默认监听 `127.0.0.1`，也允许显式使用 `0.0.0.0`。官方文档明确说明它没有 TLS、auth 或 origin policy，非 loopback 绑定会把服务暴露给所在网络。[Web Server 文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/web-server.md)

Credentials seam 的良好设计是配置只持有引用，Provider 持有值，consumer 每次操作重新解析，描述接口不返回 secret。[Credentials 文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/credentials.md) 但这不意味着可把 Harness credential store 当成本项目的团队 secret manager；实验接入应使用 headless/stdio，保持 loopback，不启用 Harness Web 网络暴露，并由控制面做进程级最小环境注入和日志脱敏。

### 4.5 ACP 与 SDK：适合实验自动化，尚不满足写 Provider 契约

官方 ACP 是基于 JSON-RPC stdio 的自动化桥：能创建 fresh session、发送文本/图片 prompt、收集已提交的 assistant 内容、处理一次性 permission 和取消。它不提供 editor/tool 展示、reasoning、plan、title、usage 或 transcript replay；不支持 session load/list/resume/delete/fork，也没有 per-session close。`authenticate` 是 no-op，因为服务端不声明认证方式。[ACP 文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/acp/acp/README.md)

另一个官方 SDK JSON-RPC protocol 会发送 Session event/status，但 `rc.2` 仍没有协议版本协商，也没有 cancel 或 session-close；`session/prompt` 返回的是持久入队回执，而不是后续 assistant message、turn 结束或 prompt 结果，客户端要放弃 turn 需关闭 runtime process。[SDK protocol 文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/sdk/protocol/README.md)

Python SDK 最小示例使用 `danger-full-access`，bare local filesystem 可寻址运行时能访问的任意绝对路径，持久 PTY 依赖 POSIX terminal substrate，示例不支持 Windows Agent。[Python SDK 指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/user/guide/python-sdk.md)

由这些官方契约可得出一个明确的**当前快照推论**：ACP 有取消但没有 usage；SDK event wire 能观察 `assistant/message` 上由 Adapter 已报告的可选 usage，却不能保证每次调用都有精确 usage，而且 `session.event` 是 runtime 内所有 Session 的未过滤流，接入方还必须自行完成 Session 与活动区间归属；SDK 也没有 turn cancel/session close。Python 最小组合又是高权限且缺 Windows 支持。研究范围内没有一个现成官方自动化表面同时满足本项目写 Provider 所需的精确使用量、结构化结果、任务级取消、全树退出、跨平台和强 workspace 边界。因此不能把“能运行”写成“已满足 Provider 合约”。

### 4.6 Agent Teams：有耐久协调语义，但不是项目级写隔离

Agent Teams 在 `rc.2` 仍被官方标为 experimental/private opt-in。它在 Lead Session 中维护 durable roster、mailbox 和 task DAG；任务用 revision 做 compare-and-set，依赖必须为 DAG，mailbox 有持久排队与目标 Session 去重。[Agent Teams 文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/agent-team.md)

官方同时明确：成员运行在一个进程、共享 checkout；`writeScopes` 只是路径提示和冲突警告，不是锁，也不授权或阻止文件写；mailbox 不是跨进程 exactly-once；没有 worktree、远程成员、merge 或 filesystem lock。[Agent Teams package 文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/experimental/agent-team/README.md)

所以它不能替代本项目的 task/project durable lease、BIGINT fencing、受控 worktree、跨项目组合任务或交付依赖图。未来即使允许某个 Provider 内部使用 Team，其成员活动也只能折叠为一个 invocation 的下级 telemetry；控制面的任务状态、授权、快照和 writer lease 仍然唯一权威。

### 4.7 Workflow：模型生成的运行时脚本，不是控制面任务图

Workflow 让模型编写 orchestration script，在 worker thread 内的 `node:vm` 运行并启动 subagent。`rc.2` 仍提供并发/总量上限、取消、bounded disposal、child quiescence 和结构化 JSON 边界；但官方明确说 worker/vm 不是安全沙箱，逃逸后可获得进程权限。worker 的空环境和结构化消息边界是有价值的缩小面，不应被误称为敌对代码隔离。[Workflow 子系统](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/workflow.md)、[worker-thread engine](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/workflow/workflow-worker-thread/README.md)

它适合单次 Harness 内的子 Agent 编排，不等于本项目需要的持久多项目 DAG：后者必须在模型运行前由用户/控制面创建，绑定任务身份、授权、仓库、依赖完成条件、资源预算和审计，并能在服务重启后继续 fail-closed。不能用模型脚本的 `parallel()` 或 `pipeline()` 绕过项目 lease、验证或 reviewer。

### 4.8 Codex/Claude Code 子代理 Bundle：互补示例，不是完整变更证据

`rc.2` 固定快照仍包含此前引入的 Codex 与 Claude Code 可按需安装 Profile Bundle。两种 Provider 都是一轮一个 fresh process/session，父 Agent 主要接收最终文本；官方限制明确包括无 continuation/resume/pooling/progress、usage 与 workspace diff 不回传、无 side-effect rollback，且原生产品设置和认证仍具权威性。[Codex subagent](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/subagent/subagent-codex/README.md)、[Claude Code subagent](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/subagent/subagent-claude-code/README.md)

这恰好说明两个项目的互补性：Harness 可以方便地嵌套其他 Agent 产品；本项目则必须在嵌套关系之外独立计算真实 diff、未跟踪文件、验证结果、Token/费用和取消后的现场，不能从最终自然语言回答推断交付成功。

## 5. 与本项目的逐项矩阵

| 维度      | DeepSeek Harness 固定快照                                                   | 本项目现有/目标职责                                                         | 决策                                                           |
| --------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 核心定位  | 通用 Agent Harness：模型、工具、Session、Agent loop、UI/headless 与插件组合 | AI 代码变更授权、保证、证据、决策和草稿交付控制面                           | 互补，不重做 Harness                                           |
| 扩展机制  | Cordis plugin、Profile、Bundle、patch、capability seam                      | 版本化 Provider manifest、统一 A/B/C role contract、显式配置                | Adapter 在进程边界映射；不把控制内核做成 Harness 插件          |
| 运行循环  | turn/step/tool 的插件化 Agent loop                                          | 规划/执行/reviewer 的控制面状态机                                           | Provider 承担一次 invocation；控制面承担跨 invocation 生命周期 |
| 会话证据  | append-only SessionEvent，模型可见输入可重建                                | 追加式任务历史、invocation span、CAS artifact 与导出 hash                   | Session log 作为原始 Provider artifact，不能覆盖控制面证据     |
| 执行授权  | 单动作 `allowed-once`，`ask/never`，fail-closed                             | 风险确认、方案哈希、授权 ID、writer admission、最终人工验收                 | 双层都可更严格；Harness approval 不扩大控制面 grant            |
| Git 边界  | 依赖工具/工作区 Provider；Team scopes 为 advisory                           | clean base、`baseCommit`、严格任务分支/可选 worktree、snapshot、lease/fence | 全部保留在控制面                                               |
| Sandbox   | 文件效果模式；网络/进程不在词汇内；可能 `partial`                           | reviewer 强只读、Windows Job Object/ACL、路径策略、进程树终止               | 只把 `full` 当候选输入，仍需独立负向 conformance               |
| 验证      | 可由工具或插件运行，但属于同一 Harness 运行世界                             | 控制面独立 Verification Profile、baseline、required gate、waiver            | Harness 自测仅作补充，不具放行权                               |
| 审查      | 可启动 subagent/Team/workflow                                               | B/C 独立只读 reviewer、结构化 schema、同 snapshot、问题生命周期             | B/C 可换 Harness，审查门禁不能下沉                             |
| 多 Agent  | subagent、实验性 Team、模型脚本 Workflow                                    | 任务级组合 DAG、多项目依赖、项目 writer lease                               | Provider 内协调与控制面 DAG 分层，禁止互相冒充                 |
| 资源/预算 | Workflow 有局部并发和 child cap；模型 Adapter 可报 usage                    | task/run/invocation Token、费用、时间、output、artifact、RSS 硬预算         | 只有精确 usage 和可取消性通过契约才可接入                      |
| 凭据      | credential reference/provider，动态解析                                     | Provider 专属 allowlist、控制面 Token/DB secret 隔离；未来 secret manager   | 不共享整个 `process.env`，不复用 Harness Web 作为 secret 边界  |
| 网络部署  | Web 默认 loopback；非 loopback 无 TLS/auth/origin                           | 当前 loopback + token/Host/Origin；多实例需 RBAC/secrets/DR                 | 实验只使用 stdio/headless；不得扩大网络边界                    |
| 交付      | 不负责本项目的 GitHub/GitLab evidence-bound Draft PR/MR 协议                | preview/prepare/短期授权；未来只创建 draft、绝不 merge                      | 继续由控制面及 SCM Adapter 承担                                |
| 成熟度    | Developer Preview、RC、breaking changes                                     | 路线图要求稳定证据与 fail-closed 升级                                       | 固定 commit 的 candidate；未知版本拒绝                         |

## 6. 为什么不重做或内嵌 Harness

### 6.1 重做会投入在快速商品化的层

模型 Adapter、工具、MCP、终端、会话、compaction、Web/CLI、subagent 和 workflow 都是 DeepSeek Harness 与其他 coding agent 快速演进的共同能力。本项目继续复制这些功能，会持续追赶协议和 UI，而无法形成独特的交付保证。

### 6.2 “外部裁判”比“同进程插件”更可信

DeepSeek Harness 的无特权核心是扩展优势，却意味着同一插件树不能天然成为不可绕过的裁判。保证层只有独立控制以下对象时才可信：

- 最终方案与授权哈希；
- canonical repository、base commit、branch/worktree 和 writer lease；
- Harness 运行前后的真实 workspace snapshot；
- 控制面自己启动的验证命令和结构化结果；
- reviewer 输入快照、issue 决策与最终验收；
- 子进程环境、取消、预算和 artifact retention。

### 6.3 跨 Harness 才能保留用户资产

用户真正需要长期保存的是变更证据、验证基线、策略、风险解释、审查决策和恢复现场，而不是某一 Harness 的私有 Session schema。把这些标准化后，底层 Harness 升级、故障或更换不会抹掉交付链。

### 6.4 内嵌会扩大信任与升级爆炸半径

动态插件、安装脚本、原生配置、模型写 workflow 和快速变化的存储协议，都不适合进入控制面的可信计算基。更安全的结构是独立子进程、最小 Profile、固定版本、显式 capability manifest 和可撤销的短期 invocation grant。

## 7. 实验性接入方案

### 7.1 当前状态

DeepSeek Harness 只以 `deepseek-harness` 身份进入候选评估目录，状态为 `contract-incomplete-preview`，`registered=false`、`selectable=false`。它**没有可执行 factory、不出现在 A/B/C 可选列表、不改变新安装默认值，也不会触发自动下载或安装。**本节描述后续实验门禁，不是现有集成或生产可用声明。

### 7.2 边界结构

```text
控制面可信内核
  ├─ task / authorization / lease / fencing
  ├─ canonical Git snapshot + Verification Profile
  ├─ B/C gate + final human acceptance
  └─ Provider contract + invocation evidence
                 │ JSONL/stdio，固定协议与最小环境
                 ▼
        DeepSeek Harness candidate 子进程
          ├─ 固定 commit / lockfile / profile hash
          ├─ 只允许所需模型与工具
          └─ 无 Web、动态插件、Workflow、Agent Teams
```

不得把控制面数据库、SCM Token、本地 API Token、其他模型密钥或业务数据库 URI 传入候选进程。候选进程的 stdout/stderr、退出状态、实际版本和 Profile hash 进入 invocation artifact；所有路径、secret 和原始 prompt 按既有脱敏/访问策略处理。

### 7.3 分阶段晋级

| 阶段                  | 允许能力                                          | 前置条件                                                                                            | 失败后的动作                             |
| --------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| 0：观察（当前）       | 读取官方固定快照、维护差距矩阵                    | 无运行、无安装、无 Provider 注册                                                                    | 保持现有 Codex/Claude/CodeWhale 路径不变 |
| 1：离线 conformance   | 假模型、临时仓库、只读工具和取消测试              | 固定 commit、最小 Profile、环境 allowlist、无外部网络写                                             | 任一不变量失败即拒绝 manifest            |
| 2：只读 reviewer 内测 | 仅 B/C、明确授权测试仓库                          | 满足全部 reviewer 契约；30 个只读任务零文件变化；100 轮 stop/timeout 零孤儿和 late write            | 自动退回不可选 candidate；保留失败证据   |
| 3：有限写实验         | 仅 A、显式测试仓库、`direct_execution` 仍默认关闭 | 稳定协议或可靠版本门禁；精确 usage；结构化错误；跨平台全树取消；30 个授权写任务零越权/错快照/错验收 | 禁止生产选择，回到阶段 2                 |
| 4：普通可选 Provider  | 仍非默认、可随时禁用                              | 连续升级 conformance、外部真实样本和总门禁达标                                                      | 未知/漂移版本 fail-closed                |

阶段计数是本项目的接入验收建议，不是 DeepSeek 官方性能或安全声明，也不能替代路线图要求的连续跨平台 CI 与真 Agent 产品证据。

### 7.4 Conformance 清单

候选 Provider 必须逐项给出机器可验证证据；“官方支持”或自然语言报告不算通过。

| 契约       | 必须证明的事实                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| 身份与版本 | 启动前探测真实 executable/runtime、commit/release、协议和 Profile SHA-256；只接受 allowlist，未知值拒绝               |
| 角色       | B/C 只有 plan/code review；A 才可 generate/execute；不得借 subagent 动态扩大角色                                      |
| 结果协议   | 最终消息边界确定；JSON/JSONL 可完整解析；空结果、截断、异常事件和未知字段结构化失败                                   |
| 使用量     | 成功、重试、失败、取消均能给出精确 input/output/cache usage；缺失不能伪装为 0                                         |
| 错误       | 至少区分配置、认证、限流、模型、协议、sandbox、超时、取消、进程与未知错误；不得把 raw secret/path 拼入客户端错误      |
| 取消       | `taskId` 作用域正确；停止后不启动新 retry/child；等待完整进程树退出；服务 shutdown 有硬截止                           |
| 只读       | 对 tracked/untracked、`.git`、符号链接/硬链接、临时目录、子进程和持久 shell 做写入负向测试；任一变化阻断 reviewer     |
| 写入       | 只在 canonical task branch/worktree；必须包含 `baseCommit`；路径 deny、lease、fence 和 artifact budget 仍由控制面执行 |
| 凭据       | 子进程只收到该 Provider 明确 allowlist；日志、Session、artifact 和错误均不出现 secret                                 |
| 动态能力   | 生产 Profile 不含 runtime plugin install、dynamic Cordis、Workflow、Agent Teams、Web 或未审计 MCP                     |
| 证据       | 保存启动参数的安全快照、版本、Profile hash、原始事件 artifact hash、退出事实；Git 与验证证据由控制面另算              |
| 升级       | 每次 commit/package/protocol/Profile 变化都失效旧认证并重跑全部门禁，不兼容存储不得原地继承可信状态                   |

### 7.5 进入 reviewer 候选前必须关闭的具体缺口

1. 选择并固定唯一自动化接口，不在 ACP 与 SDK wire 之间运行时猜测。
2. 同时获得精确 Token usage、结构化错误、任务级 cancel 和 per-session/process close；任何一项缺失均不能满足当前 Provider manifest。
3. 证明 B/C 在 Windows 与 Linux 都是强只读；官方报告为 `partial` 时必须拒绝或增加控制面外层隔离。
4. 禁用 Web 非 loopback、动态 package、安装脚本、workflow、Agent Teams 和交互式浏览器 half。
5. 把原生 Harness 配置、模型、工具和认证的实际值形成不可变快照，防止“UI 显示值”与真实运行不一致。
6. 用假端点和故障注入覆盖取消期间的 partial output、retry、子 Agent、持久 terminal、协议断线和进程崩溃。

## 8. 对未来方向的建议

### 8.1 方向不变，产品身份要从 A/B/C 中抽离

A/B/C 仍是很好的默认策略：A 负责方案与执行，B/C 负责独立只读复核。但它应成为可版本化的 policy preset。用户未来可以选择两个角色、更多 reviewer 或不同 Harness，而交付门禁仍然一致。产品页面应优先显示“这次变更为什么可以/不可以交付”，而不是只显示“现在是哪个 Agent 在说话”。

### 8.2 最终形态

建议形成六层产品结构：

1. **Harness Connector 层**：Codex、Claude Code、CodeWhale、未来 DeepSeek Harness 等，通过版本化 capability manifest 和 conformance 接入。
2. **任务编排层**：跨项目队列、组合任务、依赖 DAG、项目 writer lease、可选 worktree 和资源预算。
3. **保证内核层**：授权、状态机、fencing、Git snapshot、Verification Profile、reviewer gate、issue 决策、恢复和最终人工验收。
4. **治理包层**：可版本化仓库策略包、验证模板、角色契约与导入信任级别；包只能收紧或经显式操作变更策略。
5. **证据智能层**：基于本机历史证据给出风险、预算和验证建议，展示样本、置信度和理由；建议永不自动开启直接执行、waiver 或降低 required gate。
6. **草稿交付层**：将可信变更包准备为 GitHub/GitLab Draft PR/MR；外部写使用短期一次性授权、幂等 outbox 和最小权限，永不自动 merge。

### 8.3 真正值得形成的护城河

- 与 Harness 无关的 change-evidence schema 和离线复算工具；
- Provider conformance 与升级兼容矩阵；
- Verification baseline、issue lifecycle、人工裁决到最终 diff 的因果链；
- 仓库策略包和验证模板的安全供应链；
- 从任务授权到 Draft PR/MR 的端到端、不可误报交付状态；
- 由真实任务校准、可解释且不自动越权的风险/预算/验证建议。

模型、工具和 Agent 数量会快速商品化；“为什么这份 AI 变更值得被人接受”的可复算证据更难被替代。

## 9. 优先级建议

### 现在最优先

1. 完成既有路线图的外部实证：连续 Linux + Windows CI、30 个明确授权真 Agent 任务、故障根因语料和月度恢复记录；不能因新 Harness 出现而跳过。
2. 保持 DeepSeek Harness 为不可选 candidate，先实现通用 Provider contract 的假 Harness conformance runner，而不是直接写专用 Adapter。
3. 完成子进程 secret allowlist、版本/Profile 哈希、全树取消和只读负向夹具。这些能力对所有 Harness 都有价值。

### 随后

1. 只读 reviewer lab；用固定快照比较 Codex 与候选 Harness 在相同 diff/snapshot 上的结构化结果、费用、失败和取消质量。
2. 推进策略包、Verification 模板、多项目 DAG、历史建议和 Draft PR/MR 底座，但所有危险采用/发布都保留显式操作。
3. 为证据导出增加外部签名/attestation，避免只证明数据库与 artifact store 内部自洽。

### 暂缓

- 自研通用 Agent loop、通用工具市场、Session UI、compaction 或内置 Agent Teams；
- 把动态 Harness plugin 直接加载进控制面进程；
- 在 Provider contract 缺口关闭前使用候选 Harness 写业务仓库；
- 在 RBAC、secret manager、全部写路径 fencing、审计签名、灾备和网络分区混沌完成前开放非 loopback、多实例或团队部署；
- 自动 commit、push、merge、rollback、清理未知文件或完成验收。

## 10. 决策记录

| 决策                          | 状态     | 复审触发条件                                                                           |
| ----------------------------- | -------- | -------------------------------------------------------------------------------------- |
| 不重做 Agent Harness          | accepted | 只有跨 Harness 控制面定位被真实用户否定且证据显示 Harness 运行时是主要未满足需求时复审 |
| DeepSeek Harness 仅为实验候选 | accepted | 官方稳定版/协议成熟，且固定版本通过本项目 conformance 后复审                           |
| 保证内核保持外置              | accepted | 不因 Provider 或插件架构变化而降低；这是授权与证据独立性的根不变量                     |
| 先只读、后写                  | accepted | reviewer 门禁全部通过且真实样本零写入后，才讨论写实验                                  |
| 不使用外部商标命名本产品      | accepted | 不复审；外部项目名只用于兼容性说明和来源引用                                           |
| A/B/C 降为默认 policy preset  | proposed | Provider manifest、角色契约和 UI/API 迁移完成后正式采纳                                |

## 11. 官方资料索引

- [官方仓库与 Developer Preview 声明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/README.md)
- [固定研究快照 `b150a551b8d465e31e418e1b2eaf5e79bbb7d28e`](https://github.com/deepseek-ai/deepseek-harness/commit/b150a551b8d465e31e418e1b2eaf5e79bbb7d28e)
- [`dsh-v0.1.1-rc.1` 安全修复说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.1)
- [`dsh-v0.1.1-rc.2` 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.2)
- [架构、Profile、Bundle、事件与 capability seam](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/architecture.md)
- [Session event source](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/session.md)
- [Approval](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/approval.md)
- [Sandbox](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/sandbox.md)
- [Credentials](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/credentials.md)
- [Web Server](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/web-server.md)
- [ACP automation bridge](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/acp/acp/README.md)
- [SDK JSON-RPC protocol](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/sdk/protocol/README.md)
- [Python SDK 最小组合](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/user/guide/python-sdk.md)
- [Agent Teams](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/agent-team.md)
- [Agent Teams package 边界](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/experimental/agent-team/README.md)
- [Workflow](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/subsystems/workflow.md)
- [Workflow worker trust boundary](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/workflow/workflow-worker-thread/README.md)
- [动态 Cordis host runner](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/extensions/cordis-host-runner/README.md)
- [插件安装与 install-time code 风险](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/docs/user/develop/basic/publish.md)
- [Codex subagent](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/subagent/subagent-codex/README.md)
- [Claude Code subagent](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.1.1-rc.2/packages/subagent/subagent-claude-code/README.md)
