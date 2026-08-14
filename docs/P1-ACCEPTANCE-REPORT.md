# P1 产品化与闭环效率验收报告

更新时间：2026-08-14

## 结论

P1-01 至 P1-07 的工程实现与本地可重复门禁已通过，状态记为
`accepted（工程门禁）`。这表示路线图要求的数据、验证、可观测性、策略和可选
worktree 能力已经落到代码、迁移、API/UI 与自动化测试中；它不表示所有依赖真实任务量、
连续远程 CI 或长期运维周期的产品指标已经达成。

P1 产品总验收仍为 `in_progress`。下列结果目前没有足够外部样本，不能宣称完成：

- 授权测试集控制面成功率不低于 98%，以及任务恢复成功率 100%；
- 人工平均决策次数下降不低于 40%、重复 issue 人工决策下降不低于 50%；
- 单位成功任务模型调用次数下降不低于 30%；
- 常用模板创建时间下降不低于 50%；
- 95% 故障能从单个 `taskId` 追到根因；
- 月度、生产等价恢复演练持续满足 RPO 不高于 24 小时、RTO 不高于 60 分钟。

因此，`direct_execution` 仍默认关闭，高风险策略仍必须回到人工批准，可选 worktree
仍不是默认工作区模式。工程能力存在不等于自治范围可以扩大。

## 本轮已通过的工程证据

| 门禁 | 结果 | 证据边界 |
| --- | --- | --- |
| 后端单元与边界测试 | 400/400 passed | 本地、确定性测试 |
| 前端单元测试 | 83/83 passed | 本地、确定性测试 |
| 隔离浏览器 E2E | 9/9 passed | 专用 `_e2e` 数据库与端口 |
| 可信内核门禁 | 125/125 passed | policy coverage：lines 95.82%、branches 93.23%、functions 96.94% |
| 真实 MySQL + 临时 Git + 假 Codex 集成 | 17/17 passed | 包含完整人工/直接执行流、Profile 漂移拒绝、写后风险拒绝、不可变历史离线复算、导入、保留/GC、备份恢复与 worktree 崩溃恢复；不调用真实模型 |
| N-2 升级 | schema 13、14 均成功升级到 20 | 临时数据库；验证升级、读取与回滚备份 |
| 任务摘要 benchmark | 10,000 条消息 + 100 MiB artifact，50 samples，p95 5.6594 ms | 本机合成负载；不能外推为生产容量承诺 |
| 隔离恢复演练 | RPO 0.0000639 h；RTO 0.02573 min | 本机小型夹具、全新数据库和 artifact 目录；不是月度生产演练 |
| Production build | backend / frontend passed | 当前工作区构建 |
| Windows containment chaos | 100/100 passed；p95 72.97 ms、p99 79.51 ms | 本轮重新执行；仍不隔离同 SID 恶意进程 |

## 工作包验收

| 工作包 | 工程状态 | 已交付与本地门禁 | 仍待产品实证 |
| --- | --- | --- | --- |
| P1-01 | accepted | 任务历史正规化为追加式记录；审查修改/移除使用 immutable revision 与 tombstone；每条历史 canonical payload 均可导出、逐条复算 hash 并按服务端语义 fold；物化集合与账本在同一事务快照读取；schema v3 拒绝缺失账本或 legacy v0 降级；大 payload 进入内容寻址存储；旧 revision 篡改检测与 10k + 100 MiB benchmark 通过 | 在真实历史规模和目标硬件上持续验证容量与延迟 |
| P1-02 | accepted | 稳定 fingerprint、跨 reviewer 根因合并、`open/resolved/reopened/waived`、adopted 证据链、reviewer-only retry 与同快照验证去重；效率指标可查询 | 用真实任务队列证明人工重复决策、模型调用和误合并率改善 |
| P1-03 | accepted | 基线绑定 base commit、profile 与 snapshot；区分新增/历史/交互或环境阻塞；waiver 强制 actor、最小 scope、reason、批准时间和 expiry；最终 checkpoint 与人工验收在同一事务锁内复算当前 Profile，旧 PASS/waiver 漂移后 fail-closed；Profile key 规范化并在 worktree 模式绑定源仓库，自动检测和命令仍使用隔离工作区；过期与路径 deny 同样阻断 | 用多语言真实仓库扩充分类准确性样本 |
| P1-04 | accepted | 结构化脱敏日志；request/task/run/invocation correlation；成本、队列、成功率与恢复指标；持久告警；liveness/readiness 分离 | 用故障语料证明 95% 根因可追踪率，并验证真实值班渠道的 5 分钟响应闭环 |
| P1-05 | accepted | 迁移版本/checksum/锁；中断 DDL 精确结构复核后可重跑；事务化 import；从 SQL 一致性快照推导 CAS 清单的备份、非覆盖式恢复、保留与可恢复 GC；N-2 与坏 import 零落库门禁通过 | 建立月度、生产等价恢复记录，持续满足 RPO/RTO，而非复用本机夹具结果 |
| P1-06 | accepted | 版本化风险策略与解释；按仓库/路径/规模/验证/预算评估；创建、admission 和实际写后重评估；实际超限在 reviewer 前关闭无人值守并回到人工批准；模板不携带 `autoExecute` 或 waiver；模式、权限和预算可视化 | 真实样本中的直接执行误开启率，以及模板创建耗时下降比例 |
| P1-07 | accepted | 显式可选 worktree；同项目双任务隔离；创建后崩溃可补齐任务绑定；Git 清理成功但 DB 未提交时，恢复会在项目锁与 task/worktree 行锁内检查活跃 run/lease，安全清除悬挂绑定或 fail-closed；启动及周期 run-recovery 后在同轮再次收敛，不要求第二次重启；branch/base/path/disk 校验；超预算在新建前拒绝 | 在确有同项目并行需求时验证长期磁盘占用与人工清理体验；继续保持 opt-in |

## 关键实现边界

### 数据、导入与恢复

- `task_history_records` 以不可变顺序记录消息、方案、执行版本和审查；较大 JSON 由
  `content_artifacts` 引用，读取时复算 canonical SHA-256。
- 任务导出包含每一条 immutable revision/tombstone 的 canonical payload；离线校验器逐条
  复算 sequence/logical ID/payload/artifact hash，再 fold 为当前物化集合，不能用重算外层
  manifest 掩盖旧 revision 篡改。导出在同一 task-row 事务快照中读取物化集合与账本；固定
  schema v3 只接受正规化 history v1，缺失账本、伪装 legacy v0 或未迁移任务均 fail-closed。
- 历史任务迁移保留有期限的回滚原件；导入在单个数据库事务中完成。外部证据即使
  内部 hash 自洽也只标记为 `imported_untrusted`，不会恢复本机批准、直接执行或 waiver。
- 备份从已完成的单事务数据库 dump 推导 artifact 引用并与 manifest 交叉验证，避免 dump
  与 live DB 引用漂移；恢复只写入全新 staging
  数据库和目录，不覆盖现有目标。GC 默认进入可恢复 trash，永久清理要求离线显式确认。
- 当前导出和备份 hash 能证明内部自洽，但没有外部签名或密钥轮换，不能认证来源。

### 验证、审查与效率

- Verification baseline 是按任务与 base commit 持久化的不可变证据，并绑定 profile
  hash/version、命令 hash、workspace snapshot 和输出 hash；比较结果可离线复算。
- 进入 `awaiting_acceptance` 和最终人工 `completed` 前，都在 task 事务内锁定当前
  `verification_profiles` 项（不存在时锁唯一索引 gap）并与本轮全部结果及 waiver scope
  比较；验证后的 Profile 更新不能继续复用旧 PASS 或旧 waiver。
- Profile 数据库身份使用规范化源仓库路径；managed worktree 只是 detection/execution cwd。
  因此源仓库配置不会在 worktree 中静默失效，而没有显式配置时仍能发现只存在于 worktree
  的构建文件。前端同样只对源仓库 GET/PUT，缺少 `sourceProjectPath` 时禁用编辑器。
- waiver 只覆盖与指定 profile hash 对应的 verification coverage，不能绕过路径 deny、
  reviewer、分支、授权或最终人工验收；过期或上下文变化立即失效。
- reviewer-only retry 只重试失败的 reviewer，不重新调用 A，也不重复同 snapshot/profile
  的 Verification Profile。控制面公开 avoided A invocation、avoided verification、重复决策
  和 adopted evidence coverage 指标，但“有指标”不等于“下降比例已经达标”。

### 策略、可观测性与 worktree

- 风险决策保存 policy version/hash、input hash、风险级别、解释和 request ID；任务创建、
  写入 admission 与 A 实际写入取证后都会评估。实际路径或规模超限会在 B/C 前原子关闭
  direct-execution、使当前 run 失败并回到 `plan_ready` 等待人工批准。
- 结构化事件只保存 correlation、枚举、数值、错误 code/hash 和白名单属性，不保存
  prompt、secret 或原始错误明文；成本仍是基于 Token 和价格快照的估算值。
- `/api/health` 只表示进程存活；readiness 另行检查数据库、迁移与关键依赖。告警检测窗口
  配置上限为 5 分钟，但“检测”不等同于外部通知渠道已在 5 分钟内完成人工响应。
- worktree 位于受控根目录，记录源仓库、精确路径 hash、任务分支、base commit、状态和
  磁盘用量；清理拒绝活跃 run，并在脏现场要求再次显式确认。默认仍使用严格分支模式。

## 产品总验收仍需的外部证据

1. 完成 P0 遗留的 GitHub Linux + Windows 连续 30 次完整 CI 留存，以及新增 30 个明确
   授权真 A/B/C 任务的成功率与零事故证据。
2. 对同一任务类型预先定义基线组和启用 P1 能力的观察组，统一按成功任务统计人工决策、
   A/reviewer 调用、Verification Profile 次数、issue 合并与 reopen；样本不足时只展示原始
   数量，不报告下降百分比。
3. 为模板使用组和非模板组记录从表单开始到成功创建的耗时，并控制任务类型与填写字段，
   再判断是否达到 50% 降幅。
4. 建立覆盖队列、Provider、模型、验证、恢复、预算和 containment 的故障语料，逐项验证
   `taskId` correlation；达到 95% 前不得宣称 SLO 根因覆盖完成。
5. 在生产等价数据量和独立恢复目标上按月执行备份恢复，保存 manifest、RPO、RTO、校验
   结果和演练人；本机一次隔离夹具只能证明机制可运行。

## 下一步优先级

当前最优先的不是继续增加 P2/P3 功能，而是运行并留存上述外部证据：先完成连续跨平台
CI，再在预算、仓库、路径和验收人均明确的 30 个真实任务中同时采集 P0/P1 指标，最后把
备份恢复纳入月度运维。只有实测指标达标，P1 产品总状态才可从 `in_progress` 改为
`accepted`，并据此讨论扩大低风险自治范围。
