# AI-Factory Manager 当前项目总结

更新时间：2026-08-24

## 执行摘要

AI-Factory Manager 当前已经不是单纯的“三个 Agent 聊天和执行”原型。它已经形成一个本地优先、证据驱动、策略控制的 **AI 代码变更保证与草稿交付控制面**：复用现有 coding-agent Harness 做模型执行，在 Harness 之外独立完成方案授权、Git 隔离、证据取证、Verification、reviewer、失败恢复和最终人工验收。

方向不需要因 DeepSeek Harness 出现而推翻，但需要进一步“上移一层并收窄边界”：

- 不再把 A/B/C、多 Agent 数量或对话 UI 当作产品本体；
- 不重复实现模型 Adapter 内部、工具系统、MCP、会话压缩、子 Agent runtime 或通用 Harness UI；
- 把长期资产集中在跨 Harness 的策略、证据、门禁、恢复和交付协议；
- 先用“接收任意 Agent 或人工已有变更并独立验证”的 verify-only 模式扩大采用面，再逐步接真实草稿交付。

建议的最终产品定义是：

> **本地优先、跨 Harness 的 AI Change Assurance Gateway：把来自任意 coding agent 或人工的工作区变更，转化为授权明确、证据可复算、门禁可解释、失败可恢复、最终由人验收的变更包。**

## 当前产品真相

| 维度             | 当前状态                                                    | 不应误报为                                  |
| ---------------- | ----------------------------------------------------------- | ------------------------------------------- |
| 运行边界         | 本地、loopback、单实例、单一 OS 用户身份                    | 团队服务、局域网服务或多实例控制面          |
| Agent 策略       | A 执行、B/C 独立只读复核；角色可切换 Provider               | 固定三 Agent 产品或 Provider 自身的团队功能 |
| 执行授权         | 默认人工批准；任务级直接执行必须主动确认并绑定方案/策略     | 默认全自动开发                              |
| 交付终点         | AI 收敛后进入 `awaiting_acceptance`，只有人工可 `completed` | Agent 自己宣布完成                          |
| Provider         | Codex、Claude Code、CodeWhale 是编译注册 adapter            | 任意插件可动态安装并安全运行                |
| DeepSeek Harness | 固定版本研究候选，不可注册、不可选择                        | 已集成、可做 reviewer 或可写执行            |
| 多项目           | 有持久依赖 DAG、readiness 与 admission gate                 | 有可恢复的持久任务 scheduler                |
| 证据复用         | 本机已验收依赖的 `context_only`、`unsigned_internal` 引用   | 下游继承 PASS、授权或外部真实性             |
| 草稿交付         | 本地 preview、prepared request 和短期显式授权               | 已 push 或已创建 GitHub/GitLab Draft PR/MR  |
| 历史建议         | 本机只读 advisory，样本不足明确不可用                       | 自动改策略或经过校准的成功概率              |

## 已形成的四层架构

1. **Harness Connector 层**：把 Codex、Claude Code、CodeWhale 和未来候选执行器映射到版本化 Provider capability manifest。A/B/C 只是默认 role preset。
2. **Change Assurance Kernel**：持有方案/风险授权、writer admission、严格分支或 worktree、snapshot、Verification baseline/waiver、结构化 reviewer、预算、取消和恢复。
3. **Evidence & Policy 层**：追加式任务历史、CAS、审计链、治理/验证包、任务依赖、context-only 证据引用、历史只读建议和离线复算。
4. **Draft Delivery Gateway**：在不自动 merge 的前提下准备与证据绑定的 draft-only 交付；真实外部 adapter 仍需 secret、outbox、幂等和沙箱验收。

这四层的关键边界是：Harness 日志和 Agent 自报只能成为输入证据，不能获得验证自身、批准自身或把任务标记完成的权力。

## 已完成的工程阶段

### P0 可信执行内核

P0-01 至 P0-06 的实现和本地门禁已完成，包括显式授权链、本地 API/WS 边界、进程树 containment、事务状态机和租约、不可变 snapshot/Verification/reviewer 门禁以及资源与队列治理。P0 产品总验收仍缺连续跨平台 CI 和新增 30 个真 Agent 任务，详见[P0 验收报告](P0-ACCEPTANCE-REPORT.md)。

### P1 产品化与闭环效率

P1-01 至 P1-07 的工程门禁已完成，包括正规化历史与 CAS、问题生命周期、Verification 基线/waiver、可观测性、迁移/备份恢复、风险策略/任务模板和可选 worktree。成功率、人工决策下降、调用下降、根因追踪率和月度 RPO/RTO 仍需真实样本，详见[P1 验收报告](P1-ACCEPTANCE-REPORT.md)。

### 长期工程底座首批工作包

Provider Contract、治理与验证包、持久依赖 DAG、context-only 证据引用、draft delivery 底座、历史只读建议和部署能力声明已实现并通过各自本地门禁。长期产品总目标保持 `in_progress`，逐项边界见[长期目标工程底座验收报告](LONG-TERM-ACCEPTANCE-REPORT.md)。

## DeepSeek Harness 对方向的影响

[DeepSeek Harness 专项调研](DEEPSEEK-HARNESS-RESEARCH.md)已更新到截至 2026-08-24 的最新 Pre-release `dsh-v0.1.1-rc.2`（固定 commit `b150a55`）。其“everything is a plugin”、事件化 Session、approval、sandbox、Agent Teams 和 workflow 能力说明，通用 Harness 会快速吸收模型、工具、会话和多 Agent 编排能力；本项目继续复制这些能力不会形成稳定优势。`rc.1` 已修复 Bubblewrap `/proc/<pid>/root` 逃逸，`rc.2` 又演进了 Files API 图像复用；快速安全修复值得肯定，也进一步证明上游仍在高速预览迭代，候选状态不应提前升级。

它也强化了本项目控制面必须位于 Harness 进程之外的理由：插件树可替换，Harness sandbox 不是本项目完整的进程/网络/Git/授权边界，Team 的 `writeScopes` 也不是数据库 writer lock。只有控制面独立重取 workspace snapshot、执行 Verification、运行只读 reviewer 并要求人工验收，交付证据才不会依赖执行者自证。

因此未来方向是**战略不掉头、产品层级上移**：

- DeepSeek Harness 当前继续保持 `contract-incomplete-preview`；
- 先实现与具体 Harness 无关的 conformance runner；
- 再做固定版本、最小 Profile、嵌套 Agent/MCP/workflow 默认关闭的只读 reviewer lab；
- 只有协议版本、任务级取消、完整进程处置、精确使用量、结构化错误和只读负向夹具全部闭合后，才重新评估写执行；
- 控制面自己的 Git/Verification/reviewer/acceptance 门禁不能下沉到 DeepSeek Harness 插件中。

## 下一步最值得做的事情

优先级不是继续堆 Provider、Agent 数量或页面，而是按下列顺序把已有底座变成可证明的产品能力。

### P0：补外部产品证据

1. 留存连续 30 次 Linux + Windows 完整 CI。
2. 在明确授权测试仓库完成新增 30 个真 Agent 任务，并记录成功率、未授权执行、错误完成、孤儿进程、快照错配、人工决策和模型调用。
3. 按月执行生产等价恢复演练，建立故障语料并证明 `taskId` 根因追踪率。
4. 用多语言真实仓库校准 Verification 分类、waiver、治理包和证据复用边界。

这些是当前最高优先级，因为它们决定现有 P0/P1 和长期底座能否从“工程正确”升级为“产品可信”。

### P1：推出 verify-only 采用楔子

允许用户把 Codex、Claude Code、DeepSeek Harness、IDE 或人工已经产生的工作区变更交给控制面，不要求先由本系统规划或执行；控制面只负责：

```text
已有变更
  -> 规范化 workspace snapshot
  -> 当前仓库策略与 Verification Profile
  -> 独立 reviewer
  -> 可复算 evidence bundle
  -> 人工验收
  -> 可选 draft delivery prepare
```

这能让产品价值脱离固定 A/B/C 工作流，直接验证用户是否愿意为“可信变更包”采用系统。

### P2：Provider Contract v2 与候选 Harness 实验室

- 把 `HarnessCapabilityManifest` 与 `RoleSpec` 分离，reviewer 数量和多样性成为策略，不写死为 A/B/C；
- 建立 fake Harness conformance runner，覆盖只读/可写、取消、超时、精确使用量、结构化错误、配置快照和进程树；
- DeepSeek Harness 只从只读 reviewer 实验开始，结果不进入默认 Provider 列表；
- 每个 adapter 固定版本/Profile hash，升级必须重新跑 conformance。

### P3：签名证据与真实 draft adapter

- 为 evidence bundle 加入签名、key rotation、验证 CLI 和可离线复算格式；
- 先在专用 GitHub/GitLab 沙箱完成最小权限 secret broker、crash-safe outbox、幂等、限流、授权过期和 provider 结果校验；
- 真实 adapter 只允许精确 HEAD 的普通 push 和 Draft PR/MR 创建，继续禁止 force push、merge 和分支删除。

### P4：只在真实需求出现后实现调度与团队能力

- 持久任务 scheduler 应在出现跨项目自动派发需求后实现，至少包括优先级、`not-before`、重启恢复、资源公平、取消和失败传播；
- 团队/多实例应在出现明确付费或协作需求后再投入，前置条件是 RBAC、secret manager、分布式 writer fencing、网络分区混沌和灾备；
- 在这些门禁完成前，部署能力 API 必须继续 fail-closed 显示 blocked。

## 暂时不值得继续投入的方向

- 再造通用 Harness 的工具、终端、MCP、Session、compaction、subagent 或 workflow runtime；
- 把 DeepSeek Harness 动态插件直接加载进控制面进程；
- 为展示“更多 Agent”固定增加 D/E/F 角色；
- 在外部证据不足时把 `direct_execution` 设为默认；
- 自动 commit、push、merge 或完成任务；
- 在没有可校准样本时训练复杂风险模型或把建议分数包装成成功概率；
- 为没有真实团队需求的多租户 SaaS、国际化或高可用提前扩张边界。

## 建议的 12 个月成功标准

| 目标       | 可验证结果                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| 产品可信   | 30 次双平台 CI、30 个新增真 Agent 任务、零未授权/错误完成/孤儿/快照错配                                |
| 采用楔子   | verify-only 可从至少三类来源接收变更，均输出相同 evidence schema                                       |
| 跨 Harness | Provider Contract v2 conformance 自动化；至少一个候选 Harness 完成只读实验，但默认仍由门禁决定是否可选 |
| 证据可移植 | 签名 evidence bundle 可由独立 CLI 离线验证，不依赖原控制面数据库                                       |
| 草稿交付   | GitHub 或 GitLab 专用沙箱中完成 draft-only、最小权限、幂等与故障恢复验收                               |
| 推荐可信   | 风险/预算/Verification 建议有训练外误报、漏报、漂移和收益报告，仍不自动应用                            |
| 边界诚实   | team/multi-instance、publish、scheduler 和候选 Provider 的能力声明与真实实现始终一致                   |

## 本轮最终门禁

2026-08-24 当前工作区的最终门禁：

- 后端：512/512 passed
- 前端：125/125 passed
- 可信内核：140/140；policy coverage lines 96.30%、branches 93.42%、functions 97.22%
- 真实集成：26/26 passed（9 suites）；完整门禁连续两轮 52/52
- N-2 / schema 迁移：fresh、schema 13/14/20 → 24；中断 DDL、checksum 与重放全部通过
- E2E：production artifacts + 外部受控 runner，9/9 passed，命令自然 exit 0
- build：backend / frontend passed；E2E 消费两端 production artifacts
- 静态门禁：lint、`git diff --check` 通过；root/backend/frontend production dependency audit 均为 0 vulnerabilities
