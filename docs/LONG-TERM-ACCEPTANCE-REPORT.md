# 长期目标工程底座验收报告

更新时间：2026-08-24

## 结论

路线图长期目标的首批**工程底座**已经落到 schema 21—24、后端契约与门禁、前端只读或显式操作界面及本地自动化测试中。下表列出的七个工作包可记为 `accepted（工程底座）`。

长期产品总目标仍为 `in_progress`。这里的 `accepted` 不表示已经具备持久任务级调度、真实 GitHub/GitLab 发布、外部签名、团队共享或多实例部署，也不表示 DeepSeek Harness 已经接入。系统仍只支持本地、loopback、单实例、单一 OS 身份边界。

当前阶段最重要的交付，是把系统从固定 A/B/C 控制台推进为**跨 Harness 的 AI 代码变更保证与草稿交付控制面底座**，同时保持以下边界：

- A/B/C 是默认策略角色，不是 Provider 或 Harness 的固定实现；
- Harness 产生执行结果，控制面独立持有授权、Git 快照、验证、reviewer、恢复与最终验收；
- 可复用证据只能补充上下文，不能继承执行授权、验证豁免、reviewer 结论或人工验收；
- 草稿交付当前只做到本地 preview、prepared request 与短期授权，外部 publish 固定关闭；
- DeepSeek Harness 只进入候选评估目录，`registered=false`、`selectable=false`。

完整项目现状和后续优先级见[当前项目总结](CURRENT-PROJECT-SUMMARY.md)，DeepSeek Harness 的固定版本研究与接入门禁见[专项调研](DEEPSEEK-HARNESS-RESEARCH.md)。

## 工程底座验收矩阵

| 工作包                     | 工程状态             | 已交付的本地能力                                                                                                                                                                        | 尚未完成的产品能力                                                                                                                                                             |
| -------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| LT-01 Provider Contract v1 | accepted（工程底座） | `ai-factory.agent-harness/v1` capability manifest、严格 schema/role 校验、compiled registry、运行配置与 manifest hash 绑定；Codex、Claude Code、CodeWhale 为显式注册 Provider           | 通用 conformance runner、角色与 Harness 能力进一步解耦、第三方安全安装/升级/撤销；DeepSeek Harness 仍不可注册、不可选择                                                        |
| LT-02 仓库治理与验证包     | accepted（工程底座） | `ai-factory/governance-pack/v1`、精确字段与 hash 校验、builtin/imported-untrusted 分级、impact preview、显式激活和放宽策略二次确认；导入不得携带授权、waiver 或 secret                  | 外部签名、作者身份、可信发布源、版本解决与真正的市场/分发机制                                                                                                                  |
| LT-03 多项目依赖图         | accepted（工程底座） | 持久任务依赖、原子创建/替换、全图互斥与环检测、仅 `completed` 上游满足依赖、执行 admission 同事务重验、跨项目 readiness 查询和 UI                                                       | 持久任务级 scheduler、优先级/`not-before`、自动派发、组合任务生命周期、失败传播、资源公平性和重启后队列恢复                                                                    |
| LT-04 可复用交付证据引用   | accepted（工程底座） | 只接受声明依赖中已人工验收并 `completed` 的本机上游任务；绑定 run、execution payload、snapshot、manifest、artifact ledger、验收审计与 SHA-256；admission 重验                           | 仅限 `context_only`、`unsigned_internal`；不继承任何授权，不接受 imported-untrusted 或外部未签名证据；尚无跨实例或跨组织真实性                                                 |
| LT-05 Draft PR/MR 交付底座 | accepted（工程底座） | provider-neutral preview、`prepared` 请求、证据 hash、短期显式授权、Profile/snapshot/HEAD/branch/reviewer 漂移重验；模式固定为 `draft`；生产执行边界固定 501，伪 adapter 回调也不会执行 | `operations.publish=false`、无注册外部 adapter；没有数据库 `FOR UPDATE` 原子 claim、`consumed_at`、`publishing`/outbox/幂等恢复、真实 push、PR/MR 创建、merge 或 secret broker |
| LT-06 历史证据建议         | accepted（工程底座） | 仅使用同一规范化本机仓库的合格终态样本；风险、预算与 Verification 建议可解释并带样本数/置信度；最少 10 个样本；界面只读                                                                 | 不自动应用，不授予直接执行；尚缺真实训练外校准、误报/漏报、漂移和收益指标                                                                                                      |
| LT-07 部署能力声明         | accepted（工程底座） | 权威能力 API 和设置页明确声明 `local_single_instance` supported、loopback、exactly-one manager、single OS identity                                                                      | `team_single_instance` 和 `multi_instance` 均为 blocked；尚无 RBAC、secret manager、分布式 writer fencing、网络分区混沌与团队灾备                                              |

`accepted（工程底座）` 的判定只覆盖本轮实现和本地可重复门禁。任何依赖远程服务、真实模型额度、真实团队、长期样本或持续运维周期的结果，仍按 `in_progress` 或 `blocked` 记录。

## 工程证据索引

| 工作包 | 核心实现                                                                                                                                                    | 自动化/界面证据                                                                                                                                                                                                                           |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LT-01  | [Provider Contract](../backend/src/services/agent/provider-contract.ts)、[Provider registry](../backend/src/services/agent/provider-registry.ts)            | [registry tests](../backend/src/services/agent/provider-registry.test.ts)、[Harness catalog](../frontend/src/components/HarnessCatalogPanel.vue)                                                                                          |
| LT-02  | [Governance pack service](../backend/src/services/governance-pack-service.ts)、[schema 22](../backend/schema/22-governance-packs.sql)                       | [service tests](../backend/src/services/governance-pack-service.test.ts)、[MySQL integration](../backend/src/integration/governance-packs.integration.ts)、[catalog UI](../frontend/src/components/GovernancePackCatalogPanel.vue)        |
| LT-03  | [Task dependency service](../backend/src/services/task-dependency-service.ts)、[schema 21](../backend/schema/21-task-dependencies.sql)                      | [service tests](../backend/src/services/task-dependency-service.test.ts)、[MySQL integration](../backend/src/integration/task-dependencies.integration.ts)、[dependency UI tests](../frontend/src/components/TaskDependencyPanel.test.ts) |
| LT-04  | [Evidence reference service](../backend/src/services/task-evidence-reference-service.ts)、[schema 24](../backend/schema/24-task-evidence-references.sql)    | [route tests](../backend/src/routes/evidence-references.test.ts)、[MySQL integration](../backend/src/integration/task-evidence-references.integration.ts)、[panel tests](../frontend/src/components/EvidenceReferencePanel.test.ts)       |
| LT-05  | [Delivery service](../backend/src/services/delivery-service.ts)、[schema 23](../backend/schema/23-delivery-requests.sql)、[边界说明](SCM-DRAFT-DELIVERY.md) | [service tests](../backend/src/services/delivery-service.test.ts)、[route tests](../backend/src/routes/delivery.test.ts)、[panel tests](../frontend/src/components/DraftDeliveryPanel.test.ts)                                            |
| LT-06  | [Historical recommendation service](../backend/src/services/historical-recommendation-service.ts)、[接口说明](HISTORICAL-RECOMMENDATIONS.md)                | [service tests](../backend/src/services/historical-recommendation-service.test.ts)、[panel tests](../frontend/src/components/TaskRecommendationPanel.test.ts)                                                                             |
| LT-07  | [Deployment capability service](../backend/src/services/deployment-capability-service.ts)                                                                   | [route/service tests](../backend/src/routes/system.test.ts)、[panel tests](../frontend/src/components/DeploymentCapabilityPanel.test.ts)                                                                                                  |

## 数据与契约落点

| Schema | 主要对象                             | 关键不变量                                                                       |
| ------ | ------------------------------------ | -------------------------------------------------------------------------------- |
| 21     | `task_dependencies` 与依赖图互斥记录 | 无自依赖、无环；只有 `completed` 上游可满足；写 run admission 必须重验           |
| 22     | governance pack 与 activation        | manifest/hash/impact 绑定；显式激活；风险放宽需要额外确认；导入是 candidate-only |
| 23     | delivery request 与 authorization    | draft-only；授权与方案执行授权分离；证据漂移 fail-closed；外部 publish 未开放    |
| 24     | task evidence reference              | 只引用声明且已完成的本机依赖；完整证据链重验；作用域固定 `context_only`          |

数据库当前 schema 版本由单一常量维护为 24，生产迁移和升级夹具共享同一不可变文件序列。旧 schema 升级、部分 DDL 后重放和新库安装都必须以最终门禁结果为准。

## 最终本地门禁

以下结果来自 2026-08-24 当前工作区的最终完整门禁：

| 门禁                                         | 最终结果                                                              |
| -------------------------------------------- | --------------------------------------------------------------------- |
| 后端单元与边界测试                           | 512/512 passed                                                        |
| 前端单元测试                                 | 125/125 passed                                                        |
| 可信内核与策略覆盖                           | 140/140 passed；lines 96.30%、branches 93.42%、functions 97.22%       |
| 真实 MySQL + Git + fake Agent 集成           | 26/26 passed；9 suites；另连续两轮 52/52                              |
| N-2 / schema 21—24 迁移门禁                  | fresh、schema 13/14/20 → 24；中断 DDL、checksum、重放均通过           |
| 隔离浏览器 E2E                               | production artifacts + 外部受控 runner：9/9 passed，命令自然 exit 0   |
| 后端与前端 production build                  | passed；E2E 直接消费两端 production artifacts                         |
| Lint / dependency audit / `git diff --check` | passed；root/backend/frontend production audit 均为 0 vulnerabilities |

## 没有被本轮实现扩大授权的事项

1. `direct_execution` 仍默认关闭，只免方案执行前的交互式批准；验证、reviewer、Git 边界与最终人工验收继续强制执行。
2. Provider manifest 只描述并校验编译进本进程的 adapter，不提供从文件系统、网络或包管理器动态加载任意代码的入口。
3. 治理包导入不会激活，激活也不会继承任务授权、直接执行 consent、Verification waiver 或凭据。
4. 任务依赖就绪不会自动启动任务；没有持久 scheduler 时，系统不得宣称具备可靠队列自动派发。
5. 上游证据引用不会把上游的 PASS、reviewer 结论或人工验收变成下游的放行条件替代品。
6. 草稿交付授权只覆盖未来的普通分支 push 与创建 draft change request；当前没有可调用 adapter 的生产函数，publish 固定 501；未来必须先以同一事务完成 `FOR UPDATE` 锁定重验、原子 claim、`consumed_at`、`publishing`/outbox、幂等和崩溃恢复，才可开放外部执行。它不覆盖 commit、force push、merge、rollback、分支删除或 `completed`。
7. 历史建议永远不修改策略、预算、Profile 或任务状态。
8. 团队与多实例能力保持 blocked，非 loopback 仍不支持。

## 长期总目标仍缺的验收证据

- GitHub 留存连续 30 次 Linux + Windows 完整 CI；
- 新增 30 个明确授权的真 Agent 任务，以及成功率、零事故、人工决策和调用效率证据；
- 月度生产等价备份恢复记录和足量故障根因语料；
- 真实多语言仓库对 Verification 分类、治理包和依赖证据复用的准确性样本；
- 独立于本机内部 hash 的签名/attestation 和 key rotation；
- 专用 GitHub/GitLab 沙箱中的最小权限 secret、数据库 `FOR UPDATE` 原子 claim/consume、`consumed_at`、`publishing`/crash-safe outbox、幂等与恢复、限流、网络故障和非 draft 返回测试；
- 持久任务级 scheduler 的重启恢复、资源公平、取消和失败传播门禁；
- 若确有团队需求，RBAC、secret manager、分布式 writer fencing、网络分区/split-brain 混沌与灾备证据；
- DeepSeek Harness 或其他候选 Provider 的固定版本、只读优先 conformance 结果。

## 阶段判定

| 范围                       | 判定                                                                  |
| -------------------------- | --------------------------------------------------------------------- |
| P0 工程实现                | accepted；产品总门禁仍 `in_progress`                                  |
| P1 工程实现                | accepted；真实效率与运维指标仍 `in_progress`                          |
| 本报告七项长期工程底座     | accepted（工程底座；上述本地门禁通过）                                |
| 长期产品总目标             | `in_progress`                                                         |
| DeepSeek Harness Provider  | `contract-incomplete-preview`；`registered=false`；`selectable=false` |
| 外部 GitHub/GitLab publish | `blocked`                                                             |
| 团队/多实例部署            | `blocked`                                                             |
| 持久任务级 scheduler       | `not_implemented`                                                     |
