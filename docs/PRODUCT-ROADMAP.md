# AI-Factory Manager 产品与工程路线图

> 状态：产品与工程决策基线
>
> 生效日期：2026-08-14
>
> 最近更新：2026-08-24
>
> 适用范围：当前内测版本及后续可信执行内核、产品化和扩展性建设
>
> 文档优先级：本文件定义目标、工作包和阶段门禁；历史版本记录只描述当时事实，不覆盖本文件中的新决策。

## 1. 结论与下一步

AI-Factory Manager 已具备方案循环、严格任务分支与可选 worktree、执行循环、双 reviewer、Verification 基线差分、风险策略、可观测性、数据生命周期、失败恢复和调用监控，能够在**本地单实例、单用户、人工监督、明确授权测试仓库**中继续内测。

短期 P0“可信执行内核 v1”、中期 P1“产品化与闭环效率”和长期阶段首批七项工程底座的实现、本地迁移与可重复门禁现已完成。长期底座包括 Provider Contract、治理与验证包、任务依赖 DAG、context-only 证据引用、draft delivery 准备、历史只读建议和部署能力声明；这不等于长期产品总目标已经完成。当前最缺的不是更多模型、页面或自动化入口，而是以下持续、外部证据：

1. GitHub 留存的连续 30 次 Linux + Windows 完整 CI；
2. 新增 30 个明确授权真 A/B/C 任务，用于同时验证 P0 零事故与 P1 成功率、人工决策和调用效率；
3. 覆盖队列、Provider、验证、预算、恢复和 containment 的故障语料，用于量化 `taskId` 根因追踪率；
4. 生产等价、按月执行的备份恢复记录，而不是一次本机小型夹具；
5. 确有同项目并行需求时的可选 worktree 长期磁盘和清理数据。

**从当前代码状态出发，下一件最优先的事情是不再扩展更多 Harness、Agent 或自治入口，先运行并留存上述证据。**这些工作依赖远程 runner、真实模型额度、人工验收和时间周期，不能由本地单次实现伪装完成。任务级“无需人工批准直接执行方案”仍必须默认关闭、主动确认，并继续受策略、分支/worktree、验证、reviewer 和最终人工验收约束；产品总门禁达标前不得扩大默认自治范围。P0、P1 和长期阶段的工程/产品验收边界分别见 [P0 验收报告](P0-ACCEPTANCE-REPORT.md)、[P1 验收报告](P1-ACCEPTANCE-REPORT.md)和[长期目标工程底座验收报告](LONG-TERM-ACCEPTANCE-REPORT.md)；整体判断和后续优先级见[当前项目总结](CURRENT-PROJECT-SUMMARY.md)。

## 2. 最终产品定位

### 2.0 外部调研结论（截至 2026-08）

“同时启动和切换多个 coding agent”已经不是足够独特的产品楔子：

- GitHub Agent HQ 已把 Claude、Codex、Copilot 放入统一任务入口，并以 Agent Control Plane 提供策略、会话活动与审计日志；
- Cursor 3 已提供 Agents Window、隔离 worktree 的 `/best-of-n`，后续又增加 `/multitask`；
- Claude Code 已提供 subagent、agent teams 和 worktree 隔离；
- Codex app 已提供并行任务、独立线程和内建 worktree；
- OpenHands Enterprise 直接以含策略、预算、可观测性和自托管执行环境的 Agent Control Plane 定位。

一手资料：

- [GitHub Agent HQ](https://github.blog/news-insights/company-news/welcome-home-agents/) 与 [Enterprise Agent Control Plane GA](https://github.blog/changelog/2026-02-26-enterprise-ai-controls-agent-control-plane-now-generally-available/)
- [Cursor 3 Agents Window 与 `/best-of-n`](https://cursor.com/changelog/3-0) 及 [`/multitask` 与 worktree](https://cursor.com/changelog/04-24-26)
- [Claude Code agent teams](https://code.claude.com/docs/en/agent-teams)、[subagents](https://code.claude.com/docs/en/sub-agents) 与 [worktrees](https://code.claude.com/docs/en/worktrees)
- [Codex app 并行 Agent 与 worktree](https://openai.com/index/introducing-the-codex-app/)
- [OpenHands Enterprise Agent Control Plane](https://www.openhands.dev/blog/openhands-enterprise-agent-control-plane)

因此，本项目不能再把“A/B/C 同屏或并行”当作核心护城河。更有价值的方向是成为**跨 Agent Harness 的 AI 代码变更保证、证据与决策层**：无论底层换成 Codex、Claude Code 或其他 Agent，都输出同一套授权、快照、验证、审查、预算、恢复和人工验收证据。A/B/C 是可配置策略角色，不是产品本身。

### 2.1 一句话定位

AI-Factory Manager 最终应成为一个**本地优先、跨 Harness、证据驱动、策略控制的 AI 代码变更保证与草稿交付控制面（AI Change Assurance Gateway）**：把来自 Agent 或人工的工作区变更转化为可审计、可验证、可恢复、可人工接管的代码变更包，同时复用 Codex 等现有 Agent Harness 的执行能力。

### 2.2 最终交付物

系统的核心交付不是一段聊天记录，也不是“Agent 声称已经完成”，而是一个可核验的变更包：

- 明确需求、方案版本和执行授权；
- 固定的 base commit、结果快照、tracked/untracked manifest 和内容哈希；
- 与结果快照绑定的 Verification Profile 结果；
- B/C reviewer 的结构化问题、人工或策略裁决及修复证据；
- 完整 run、调用、Token、费用、失败和恢复记录；
- 可选择提交、继续修改或回滚的隔离 Git 现场。

### 2.3 目标用户与核心场景

- 主要用户：需要同时利用多个 Agent 角色，又要求保留控制权和证据的个人开发者或小型本地研发团队。
- 主要场景：跨文件功能实现、缺陷修复、受控重构、依赖升级、测试补强和文档同步。
- 默认交互：人批准方案，人最终验收；系统负责执行、验证、审查、恢复和证据整理。
- 可选交互：用户显式授权“无需人工批准直接执行方案”，但仍保留验证、reviewer、最终验收和 Git 边界。

### 2.4 明确不做

- 不重复实现通用 Agent Harness、模型推理服务或 IDE；
- P0/P1 阶段不做公网多租户 SaaS；
- 不以自然语言报告替代真实 Git 和验证证据；
- 不默认自动 commit、push、merge、删除分支或标记 `completed`；
- 不以增加 Agent 数量掩盖状态、证据和进程可靠性问题。

## 3. 已确认的产品决策

### 3.1 默认 Agent 配置

新安装和完成配置迁移后的目标默认值如下：

| 角色 | Provider | 模型            | 推理强度 | 服务等级          | 权限与职责                                 |
| ---- | -------- | --------------- | -------- | ----------------- | ------------------------------------------ |
| A    | Codex    | `gpt-5.6-sol`   | `xhigh`  | `fast`（快速）    | 主力；生成方案、做决策并在任务工作区写代码 |
| B    | Codex    | `gpt-5.6-terra` | `xhigh`  | `default`（标准） | reviewer；只读审查方案和代码               |
| C    | Codex    | `gpt-5.6-terra` | `xhigh`  | `default`（标准） | 独立 reviewer；只读审查方案和代码          |

共同约束：

- 三个角色逻辑隔离，不能因为 Provider 相同而复用会话或共享未声明上下文；
- Codex 调用使用 `exec --json --ephemeral`，A 使用 `workspace-write`，B/C 使用 `read-only`；
- 每个 run 必须保存实际 provider、model、reasoning effort、service tier 和只读标志的不可变快照；
- Claude Code 和 CodeWhale Adapter 可继续作为显式可选 Provider，但不再是新安装默认值；
- 新库默认值和已知旧内置默认迁移已经实现；显式自定义值保留。实际 invocation 参数以运行 span 为权威。

模型选择依据：OpenAI 的当前模型指南把 `gpt-5.6-sol` 定位为旗舰能力，把 `gpt-5.6-terra` 定位为智能与成本平衡，并确认二者都支持 `xhigh`；因此 A 使用 Sol、B/C 使用 Terra 与本项目“强执行者 + 两个成本更可控的独立 reviewer”角色划分一致。费用估算使用 2026-08-12 官方快照：Sol 输入/输出分别为 $5/$30 每百万 Token，Terra 为 $2/$12；超长输入和缓存写入的特殊计费尚未纳入估算，UI 必须标为估算值。`fast` 是本控制面的配置别名，Codex Adapter 映射为 `priority`；实际可用性以本地 Codex CLI 和 invocation span 为准。[OpenAI GPT-5.6 模型指南](https://developers.openai.com/api/docs/guides/latest-model)、[Sol 模型页](https://developers.openai.com/api/docs/models/gpt-5.6-sol)、[Terra 模型页](https://developers.openai.com/api/docs/models/gpt-5.6-terra)

### 3.2 执行授权策略

产品界面将该能力称为“无人值守/直接执行”。当前 API/数据库兼容使用 `autoExecute` 作为任务级权威开关；后续仍应把授权证据与“授权后如何启动”拆成两个正交维度：

```text
approvalPolicy: required | direct_execution
startPolicy: manual | after_authorization
```

#### `required`（默认）

- 方案收敛后进入 `plan_ready`；
- 只有真实人工批准才能产生授权记录并进入 `approved`；
- `startPolicy=after_authorization` 仅表示批准后立即开始，不代表可以省略批准；
- 未批准任务不能进入 `executing`。

#### `direct_execution`（显式免方案批准）

- 必须由用户在任务创建时或规划开始前显式选择，默认关闭；
- 必须持久化操作者、时间、客户端、request ID、策略版本和风险提示确认；
- 任务创建时的风险确认必须持久化为可审计策略授权；方案阶段结束后允许从 `plan_ready` 直接进入 `executing`，但必须产生明确系统事件，不能静默跳转；
- 达到最大方案轮次仍未收敛时，当前语义是保存并使用最新候选方案继续开发；UI、授权证据与审计消息必须明确显示这一高风险事实；
- 只免除“方案执行前的交互式人工批准”，不免除严格分支、Verification Profile、B/C 审查和 `awaiting_acceptance` 人工最终验收；
- 不授权自动 commit、push、merge、rollback、删除文件范围外内容或标记 `completed`；
- 活跃 run 中不得切换该策略；导入任务不得携带可直接生效的免批准授权。

安全迁移规则：`autoExecute=true` 保持其既有无人值守语义；但导入数据、全局默认和模板不得把 false 隐式提升为 true。未来拆分字段时必须保持行为等价并保存迁移证据。

### 3.3 当前授权实现

- 新建无人值守任务必须携带主动风险确认，并在同一创建事务中写入 `direct_execution_consent`；
- 最终方案产生后，控制面以方案 SHA-256 生成 `direct_execution_plan_grant`，写 run 必须引用兼容授权 ID、匹配当前方案哈希并保存配置快照；
- 人工批准产生独立 `plan_approval`。旧无人值守任务缺少新版风险授权时安全停在 `plan_ready`，人工批准会原子降级为人工模式；
- 导入包强制 `autoExecute=false`，导入的历史人工确认不构成本机授权；
- 授权、run 和状态事件写入追加式哈希链审计，并携带 request ID。

这已经解决“只看 UI 开关就允许写入”的冲突；execute admission、暂停替换、成功/失败/取消、人工验收、delete、review decision 和项目 commit/rollback 均已接入事务化 writer boundary、项目独占锁或持久 lease/fencing，并有真实 MySQL 竞争测试。

目标状态主链为：

```text
planning -> plan_ready -> approved -> executing
                    `---------------> executing（显式 direct_execution）

executing -> reviewing -> executing
executing -> awaiting_acceptance -> completed
executing -> failed / cancelled
```

## 4. 当前能力与关键缺口

| 领域   | 已有能力                                                                                                                                                             | 尚未闭合的风险                                                                     |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 状态机 | 集中合法边、授权表、追加式哈希审计、effective run 配置快照、原子暂停/恢复/验收、周期恢复、数据库 task/project lease 与 BIGINT fencing                                | 外部绕过控制面的进程不能被数据库 fencing 阻止；未来多实例仍需网络分区混沌          |
| 进程   | 统一流式 supervisor、AbortSignal、两类超时、输出上限、Unix 进程组、Windows 原生 Job Object/ACL、退出等待                                                             | 同一 OS 用户身份下的恶意进程不在 ACL 隔离边界内                                    |
| Git    | 默认严格分支；可选受控 worktree；完整 SHA、dirty 前置门禁、祖先校验、commit/rollback、项目锁、工作区 snapshot、生命周期与磁盘预算                                    | 外部进程写 Git 仍是环境信任边界；worktree 长期磁盘/清理体验尚缺真实负载数据        |
| 验证   | Profile 编辑/API、Maven/Gradle/.NET 检测、argv、required fail-closed、工作区变更重取证、基线差分、最小 scope/expiry waiver                                           | 仍需用多语言真实仓库扩充失败分类样本                                               |
| 审查   | B/C 只读、结构化 JSON、同 snapshot、reviewer-only retry、问题 fingerprint/生命周期                                                                                   | 仍需用真实任务量化重复决策和调用下降比例                                           |
| 证据   | Workspace Snapshot v3、正规化追加式任务历史、tracked/untracked 与大 JSON 的内容寻址存储、固定导出 section、授权/run/预算/lease/fence 清单、离线复算、保留/GC/备份    | 导出与备份尚无外部签名，只能证明内部自洽；真实历史规模仍需持续容量观测             |
| 并发   | 全局/角色/项目有界队列、持久租约、请求/Token/预估 USD/时间/output/artifact/RSS 硬预算、进程树总量和聚合 RSS                                                          | 实时调度 Promise 仍是进程内；重启取消队列而非恢复；费用为估算值                    |
| 安全   | loopback、Host/Origin、本地高熵凭据、写 API/WS 授权、413/429、路径策略                                                                                               | 不隔离同一 OS 用户下的恶意进程；非 loopback/RBAC 明确不支持                        |
| 运维   | 脱敏结构化日志、request/task/run/invocation correlation、成本/队列/恢复指标、SLO/持久告警、liveness/readiness、迁移 checksum/锁、N-2、事务化导入、备份恢复与保留策略 | 95% 故障根因覆盖、真实通知响应和月度生产等价 RPO/RTO 尚待持续实证                  |
| 测试   | 后端 512、前端 125、production-artifact E2E 9、真实 MySQL/Git/fake Codex 集成 26、可信内核 140、Windows 混沌 100/100，双 build 通过；集成完整门禁连续两轮 52/52 | 尚缺 GitHub 留存的连续 30 次 Linux+Windows CI，以及新增 30 个明确授权真 Agent 任务 |

## 5. P0：可信执行内核 v1

P0-01、P0-02 和 P0-03 可以并行启动；P0-04 依赖 P0-01 并与 P0-03 联调；P0-05 依赖 P0-04；P0-06 依赖 P0-03/P0-04；P0-07 汇总前六个工作包并负责最终放行。建议以 0—8 周为短期窗口，但以验收结果而非日期作为完成条件。

### P0 工作包

| ID    | 工作包与交付                                                                                                                                                                                      | 依赖                 | 可量化验收标准                                                                                                                                                                                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0-01 | **授权策略与默认 Agent 迁移**：引入授权主体和策略版本；把兼容 `autoExecute` 映射为明确授权记录；更新新库默认 Agent；为每个 run 保存配置快照                                                       | 无                   | 新库 A/B/C 默认值与 3.1 完全一致；`required` 任务在 100% 状态路径测试中均不能无人工授权进入执行；`direct_execution` 必须有显式持久化授权事件；每个写 run 都关联 authorizationId；B/C 100% 调用为只读；两种模式最终均停在 `awaiting_acceptance`                          |
| P0-02 | **本地 API/WS 安全边界**：本地高熵凭据、Host/Origin allowlist、CSRF 防护、写操作授权、请求大小和速率限制；错误响应不泄漏 prompt、密钥和绝对临时路径                                               | 无                   | 所有写 API 和 WS 握手要求至少 128-bit 凭据；无 token、非法 Origin、非法 Host 和跨域表单测试全部 401/403 且 DB/Git 零变化；超限请求在启动 Agent 前返回 413/429；安全回归测试进入 CI                                                                                      |
| P0-03 | **进程 containment 与取消**：Windows Job Object，Unix 进程组；AbortSignal 贯穿 Agent、retry、验证和 shutdown；总超时与 no-progress heartbeat 分离；退出前等待终止确认                             | 无                   | 连续 100 次 stop/timeout/SIGTERM 混沌测试为 0 孤儿进程、0 次停止后重新启动 retry、0 次停止后仓库写入；停止到完整进程树归零 p95 ≤ 5 秒、p99 ≤ 10 秒；shutdown 有硬截止时间和明确失败日志                                                                                 |
| P0-04 | **事务化状态机与租约**：集中定义合法状态边；task、run、result、authorization 和 audit event 同事务；乐观版本或 fencing token；任务和 canonical project 的持久租约                                 | P0-01；与 P0-03 联调 | 对每个持久化边界注入崩溃，重启后 100% 满足状态不变量；任一 task/project 最多 1 个有效写 run；双请求和双进程竞争测试只有 1 个成功；无 `completed run + executing task` 等矛盾组合                                                                                        |
| P0-05 | **不可变证据与验证门禁**：为每轮生成 snapshotId、完整 commit SHA、tracked/untracked manifest hash；验证、reviewer 和执行版本绑定同一 snapshot；检测验证引起的工作区变化；空/缺失 Profile 明确失败 | P0-04                | 100% 进入 `awaiting_acceptance` 的任务在同一 snapshot 上具有至少 1 条 required PASS，或有效、显式且可审计的 waiver；所有启用 reviewer 均成功且无阻断问题；验证改变工作区时重新取证或阻断；空 Profile、无法检测命令、解析失败且无 waiver 时不得收敛；证据可离线复算 hash |
| P0-06 | **资源、费用和队列治理**：全局/项目/角色并发上限；请求、prompt、输出、artifact、Token、USD 和 wall-clock 预算；有界数据库等待队列；背压和取消                                                     | P0-03、P0-04         | 20 个并发启动请求下进程数和 RSS 不超过配置阈值；预算超限在下一次模型调用前终止；任务费用不再恒为 0；队列有长度、等待时间和拒绝指标；同项目仍严格串行                                                                                                                    |
| P0-07 | **可信内核验证套件与 CI**：真实隔离 MySQL、临时 Git 仓库、可控 OS 假 CLI、迁移、崩溃、CSRF、进程树和并发测试；lint/build/unit/integration/E2E 必跑                                                | P0-01—P0-06          | 当前单元测试不得回退；可信内核关键分支覆盖率 ≥ 90%；连续 30 次完整 CI 零 flaky；所有合法和非法状态边均有测试；授权测试仓库真 A/B/C smoke 只能人工显式触发，不进入普通 CI                                                                                                |

### P0 当前实施状态（2026-08-14）

| 工作包 | 状态        | 本轮证据与未完成项                                                                                                                                                       |
| ------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P0-01  | accepted    | A/B/C 默认迁移、风险 consent、最终方案授权、每 run effective 配置与 settings hash 已实现；真实 MySQL/fake Codex 两种授权路径通过                                         |
| P0-02  | accepted    | loopback、Host/Origin/token、写 API/WS、413/429、错误收敛已进入单测和浏览器 E2E；同 OS 用户隔离明确不在边界内                                                            |
| P0-03  | accepted    | Unix 进程组与 Windows suspended start + Job Object/私有 ACL；最终 100/100 混沌零孤儿/零 late write，p95 72.97ms、p99 79.51ms                                             |
| P0-04  | accepted    | task/project 持久 lease、heartbeat/过期接管、BIGINT fencing、原子 admission/finalizer/recovery/人工验收及项目操作锁；真实 MySQL 竞争 4/4 通过                            |
| P0-05  | accepted    | Snapshot v3、原始 artifact CAS、required/waiver/reviewer 同快照门禁、验证改写复取证、固定导出与离线原件复算通过；无签名状态明确标注                                      |
| P0-06  | accepted    | Token/预估 USD/wall-clock/output/artifact/RSS 硬预算、全局/角色/项目队列、DB 有界等待、进程树总量/聚合 RSS 与 20 并发拒绝门禁已实现                                      |
| P0-07  | in_progress | 当前本地门禁：512/125/9/26，可信内核 140/140、策略 branches 93.42%，Windows 100/100；待 GitHub 留存连续 30 次 Linux+Windows CI 与 30 个新增授权真任务，才可完成产品总验收 |

### P0 总门禁

以下是将 `direct_execution` 从显式内测能力扩大到更广泛默认策略前必须满足的总门禁：

- P0-01 至 P0-07 全部通过且证据链接入任务导出；
- 至少 30 个授权测试仓库任务完成，控制面自身成功率 ≥ 95%；
- 0 次未授权执行、0 次错误 `completed`、0 次孤儿进程、0 次证据快照错配；
- required gate 和 reviewer gate 的阻断路径均经过故障注入；
- 用户能在启动前看到模式、写权限、预算、目标仓库和不可自动进行的 Git 操作。

若任一 P0 指标不满足，`direct_execution` 只允许在用户主动确认的授权测试仓库中内测，不得成为默认模式或由策略自动开启。

## 6. P1：产品化与闭环效率

P1 建议作为 2—6 个月的中期目标。它不降低 P0 门禁，而是在可信内核上提高可运维性、吞吐和用户决策效率。

| ID    | 工作包与交付                                                                                                                                            | 依赖                | 可量化验收标准                                                                                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1-01 | **正规化 artifact 与追加式审计**：消息、计划、执行版本、审查、验证输出拆出 tasks 大 JSON；内容寻址 artifact store；完整导出清单和 hash                  | P0-04、P0-05        | 10,000 条消息和 100 MiB artifact 下任务摘要 API p95 ≤ 300 ms；导出包 100% 包含授权、配置、run、调用、Git、验证和审查链；篡改任一 artifact 可被检测             |
| P1-02 | **问题生命周期与 reviewer-only retry**：稳定 fingerprint、B/C 根因合并、open/resolved/reopened、采纳项到 diff/验证/reviewer 的追踪；只重试失败 reviewer | P0-05、P1-01        | reviewer 传输/格式故障时 A 空跑次数为 0；相同 snapshot 不重复 Verification Profile；重复 issue 人工决策数下降 ≥ 50%；每个 adopted issue 都有修复或拒绝收敛证据 |
| P1-03 | **Verification 基线差分和 waiver**：区分新增失败、历史失败和交互式阻塞；waiver 含 actor、scope、reason、expiry；路径 allow/deny gate                    | P0-05、P1-01        | 未新增失败的判断可复算；所有 waiver 均有到期时间和最小作用域；过期 waiver 自动阻断；禁止路径写入在 reviewer 之前即失败                                         |
| P1-04 | **可观测性与运维 SLO**：结构化日志、request/run/invocation correlation、队列/费用/成功率/恢复指标、告警、健康与就绪分离                                 | P0-06、P1-01        | 95% 故障可从单个 taskId 追到根因；关键告警 5 分钟内触发；任务、模型、Provider、阶段维度成本可查询；日志不含 prompt/secret 明文                                 |
| P1-05 | **版本迁移、备份恢复和导入导出**：schema migration 版本/checksum/锁；事务化 import；备份、恢复演练和数据保留策略                                        | P0-04、P1-01        | 支持至少 N-2 升级测试；并发启动只有一个迁移者；坏 import 零落库；月度恢复演练满足 RPO ≤ 24 小时、RTO ≤ 60 分钟                                                 |
| P1-06 | **风险策略与任务模板**：按仓库、路径、变更规模、验证覆盖和预算决定是否允许直接执行；模式、权限、预算和风险可视化                                        | P0-01、P0-02、P1-03 | 高风险策略 100% 强制回到人工批准；策略决策有版本和解释；直接执行误开启率为 0；常用任务模板创建时间下降 ≥ 50%                                                   |
| P1-07 | **可选 worktree 隔离**：只用于同项目并行、高风险自动执行和保留多个现场；生命周期、磁盘预算和清理可审计                                                  | P0-03—P0-06         | 同项目多任务文件系统零交叉写；崩溃恢复后无悬挂 worktree；清理只作用于已验证目标；磁盘超预算时拒绝新建而非破坏旧现场                                            |

### P1 当前实施状态（2026-08-14）

`accepted（工程门禁）` 只表示实现、迁移和本地可重复门禁通过；依赖真实任务量、远程
CI 或运维周期的指标单独列为产品状态，不能用本机测试替代。完整证据见
[P1 验收报告](P1-ACCEPTANCE-REPORT.md)。

| 工作包 | 工程状态 | 本地证据                                                                                                                                                                                                                                          | 产品状态与未完成项                                                             |
| ------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| P1-01  | accepted | 正规化追加式历史、审查 revision/tombstone、内容寻址 artifact；完整历史 payload 逐条离线复算并 fold，物化集合与账本使用同一事务快照，schema v3 禁止缺失账本或 v0 降级，旧 revision 篡改可检测；10,000 条消息 + 100 MiB、50 samples，p95 20.0517 ms | in_progress：继续验证真实历史规模与目标硬件容量                                |
| P1-02  | accepted | reviewer-only retry、同 snapshot/profile 验证去重、fingerprint/生命周期/adopted 证据与效率指标均已实现                                                                                                                                            | in_progress：真实任务中的重复人工决策、调用下降和误合并率尚未量化              |
| P1-03  | accepted | 基线绑定与离线复算、新增/历史/阻塞分类、actor/scope/reason/expiry waiver、路径 deny 前置门禁；checkpoint 与人工验收事务内锁定复算当前 Profile，漂移后旧 PASS/waiver 失效；Profile key 规范化并在 worktree 中绑定源仓库，自动检测/命令使用隔离 cwd | accepted（本地产品门禁）；继续扩充真实多语言仓库样本                           |
| P1-04  | accepted | 脱敏结构化日志、全链 correlation、分维度指标、≤5 分钟检测窗口告警、health/readiness；生产异常仅输出 allowlist 与 SHA-256 指纹                                                                                                                     | in_progress：95% 根因追踪率和真实通知响应尚无足量故障语料                      |
| P1-05  | accepted | 事务化 import、保留/GC、从一致性 SQL 快照推导 CAS 清单的完整备份、非覆盖恢复；fresh、schema 13/14/20 → 24 与中断 DDL 重放通过；本机演练 RPO 0.000269 h、RTO 0.0698 min | in_progress：一次小型夹具不等于月度生产等价恢复演练                            |
| P1-06  | accepted | 版本化风险策略/解释、创建/admission/实际写后规模重评估；超限在 reviewer 前原子降级人工；无隐式 direct-execution/waiver 模板、可视化                                                                                                               | in_progress：真实误开启率和模板创建耗时下降尚未量化                            |
| P1-07  | accepted | 同项目双 worktree 隔离、创建与清理崩溃恢复、清理/recovery/admission 共用项目锁；缺失路径在活跃 run/lease 下 fail-closed，启动及周期 run-recovery 后同轮二次收敛并清除悬挂绑定；精确路径/branch/base/disk 门禁集成通过                             | accepted（可选工程能力）；保持 opt-in，并在真实需求出现后观察长期磁盘/清理数据 |

## 7. 短期、中期、长期目标

### 短期：0—8 周

目标：从“可运行内测”升级为“可信执行内核 v1”。

- 完成全部 P0 工作包；
- `autoExecute` 授权链和 A/B/C 默认 Codex 配置迁移已实现，完成全状态矩阵与真实 run 快照验收；
- 建立真实 MySQL + Git + 假 CLI 的故障注入 CI；
- 保持 `direct_execution` 默认关闭；P0 总门禁通过前只允许显式授权测试仓库内测。

阶段产物：一个在授权测试仓库上可稳定停止、恢复、验证和复核的本地控制面。

### 中期：2—6 个月

目标：把可信内核产品化，降低人工决策和运维成本。

- P1-01 至 P1-07 的工程实现和本地门禁已完成；
- artifact、审计、费用、SLO、告警、备份恢复、风险策略、任务模板和可选 worktree 已形成可运行闭环；
- reviewer-only retry、问题 fingerprint、基线差分和效率指标已经可以支撑后续量化；
- `direct_execution` 仍只在策略允许且用户显式开启的低风险任务中使用，不成为全局或模板默认；
- P1-07 worktree 已实现但保持 opt-in，只在真实同项目并行或现场保留需求中启用。

阶段量化目标仍待真实样本验收：授权测试集控制面成功率 ≥ 98%，任务恢复成功率 100%，人工平均决策次数下降 ≥ 40%，单位成功任务模型调用次数下降 ≥ 30%。在完成对照样本前不得将这些目标写成已达成结果。

### 长期：6—18 个月

目标：成为可扩展的“AI 变更交付控制面”，而不是只服务单个仓库的聊天控制台。

- 支持可插拔 Provider、仓库策略包和验证模板市场，但保持角色契约统一；
- 支持多项目队列、组合任务、依赖图和可复用交付证据；
- 在确有需求且分布式租约、RBAC、secret 管理、审计和灾备完成后，评估多实例或小团队共享部署；
- 与 GitHub/GitLab PR 流程集成时，默认只创建草稿交付，不自动 merge；
- 逐步形成基于历史证据的风险评分、预算建议和验证策略推荐。

长期目标不是“完全无人”，而是让低风险任务可在明确策略内自治，高风险任务能及时、完整、可解释地交还给人。

#### 长期工程底座当前实施状态（2026-08-24）

`accepted（工程底座）` 只表示契约、迁移、API/UI 和本地可重复门禁已落地，不表示对应的外部服务、长期样本或团队部署已经产品化。完整证据和最终门禁数字见[长期目标工程底座验收报告](LONG-TERM-ACCEPTANCE-REPORT.md)。

| 长期工作包           | 工程状态             | 本地交付                                                                                                       | 产品状态与未完成项                                                                                                                                                         |
| -------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider Contract v1 | accepted（工程底座） | 版本化 capability manifest、compiled registry、角色契约与运行快照 hash；Codex/Claude Code/CodeWhale 可显式选择 | `in_progress`：通用 conformance runner 与 Contract v2 尚未完成；DeepSeek Harness 为 `registered=false`、`selectable=false` 候选                                            |
| 治理与验证包         | accepted（工程底座） | 精确 schema/hash、builtin/imported-untrusted 分级、impact preview、显式激活和放宽二次确认                      | `in_progress`：无外部签名、可信发布源、版本解决或真正市场                                                                                                                  |
| 任务依赖 DAG         | accepted（工程底座） | 持久依赖、原子环检测、仅 completed 上游满足、admission 重验、跨项目 readiness                                  | `in_progress`：持久任务级 scheduler、自动派发、优先级、重启恢复和组合任务失败传播未实现                                                                                    |
| 可复用证据引用       | accepted（工程底座） | 只引用本机已验收 completed 依赖，绑定 snapshot/artifact/audit/hash 并在 admission 重验                         | `in_progress`：仅 `context_only`、`unsigned_internal`，不继承任何授权或门禁，无外部真实性                                                                                  |
| Draft PR/MR 交付底座 | accepted（工程底座） | 本地 preview、prepared request、短期显式授权和证据漂移重验；生产执行边界固定 501，不执行任何 adapter 回调      | `blocked`：`publish=false`，无 GitHub/GitLab 外部 adapter；真实接入前必须实现数据库 `FOR UPDATE` 原子 claim、`consumed_at`、`publishing`/outbox、幂等与恢复、secret broker |
| 历史证据建议         | accepted（工程底座） | 本机同仓库合格样本的只读风险/预算/Verification advisory                                                        | `in_progress`：不自动应用；缺训练外校准、漂移和收益指标                                                                                                                    |
| 部署能力声明         | accepted（工程底座） | 权威声明 local single-instance supported                                                                       | `blocked`：team/multi-instance 仍缺 RBAC、secret manager、分布式 writer fencing、网络分区混沌和灾备                                                                        |

DeepSeek Harness 的架构、安全边界和实验接入建议见[专项调研](DEEPSEEK-HARNESS-RESEARCH.md)。它证明通用 Harness 能力应留给上游执行器，不改变本项目位于 Harness 之外持有授权、证据、门禁和最终人工验收的方向。

## 8. 全局 No-Go

以下事项在对应门禁完成前禁止实施或宣称完成：

1. 不得把 `direct_execution` 设为全局默认，也不得由旧 `autoExecute`、导入数据或任务模板隐式开启；
2. 不得在无授权记录、非 Git 仓库、基础工作区不干净、分支/base commit 无法验证时启动写 Agent；
3. 不得在缺少同一 snapshot 的 required PASS（或有效显式 waiver），以及所有启用 reviewer 的成功无阻断结论时进入 `awaiting_acceptance`；
4. 不得因 Agent 报告“已测试”“已完成”而覆盖控制面验证失败；
5. 不得自动 commit、push、merge、rollback、清理未知未跟踪文件或标记 `completed`；
6. Windows Job Object/ACL 与本地 100 轮混沌已经通过，但在连续跨平台 CI 与 30 个授权真任务的总门禁完成前，仍不得把无人值守执行设为默认或自动策略；
7. 不得在分布式租约、RBAC 和 secret 管理完成前支持多实例或非 loopback 部署；
8. 不得用 worktree、多 Agent 或更多重试绕过状态原子性、证据一致性和资源预算问题；
9. 不得把模型、Provider 或 UI 显示值当成实际运行证据；run 配置快照和 invocation span 才是权威；
10. 已有迁移账本和本机隔离恢复演练，但在没有按月、生产等价的备份恢复记录前，不得承诺生产级 RPO/RTO 或数据可靠性。
11. 不得把 Provider 候选记录等同于可执行集成；尤其 DeepSeek Harness 在 `registered=false`、`selectable=false` 时不得出现在 A/B/C 可选项或承担写执行。
12. 不得把本地 draft delivery preview、prepared request 或授权记录描述为已经 push 或创建 GitHub/GitLab PR/MR；真实 adapter 上线前必须保持 `publish=false`。
13. 不得把任务依赖 readiness 描述为持久调度；在 scheduler 未实现前，依赖满足也不能触发隐式自动派发。
14. 不得用上游证据引用继承执行授权、Verification waiver、reviewer 结论或人工验收；引用的作用域始终为 `context_only`。

## 9. 路线图治理

- 每个工作包必须有 owner、设计记录、迁移/回滚方案、测试清单和证据链接；
- P0/P1/长期工作包状态只允许 `not_started / in_progress / blocked / accepted`，`accepted` 必须附量化证据，并明确是工程门禁还是产品总验收；
- 所有新功能先说明它改变了哪条授权、状态、Git、验证或恢复不变量；无法说明时不得进入实现；
- 本文件中的默认 Agent 和批准策略是最新产品决策；`docs/V1-V4-VERSIONS.md`、`docs/V5-VERSION.md` 和真实 Task 13 记录继续作为历史事实；
- 若实现与本文件冲突，先更新决策和风险说明，再改代码，不能让代码偶然行为反向定义授权语义。
