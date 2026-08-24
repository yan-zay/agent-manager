# 可信内核质量门禁

更新时间：2026-08-20

## 门禁口径

`npm run test:trusted-kernel` 同时执行三类证据，任一失败即失败：

1. `test:trusted-kernel:policy-coverage`：对确定性的授权、状态、证据、验证、验收、子进程环境授权和资源预算决策执行行/分支/函数三项 `>= 90%` 的硬阈值。
2. `test:trusted-kernel:db-faults`：覆盖持久租约、任务预算、SessionManager 事务边界和启动恢复的可回滚故障注入；真实 MySQL 竞争与 Git/假 CLI 组合另由 `test:integration` 强制执行。
3. `test:trusted-kernel:os-boundaries`：真实启动并终止进程树，验证无进展/总超时、输出/RSS 上限、取消、Windows Job Object 后代遏制、工作区原件捕获和私有临时文件。

策略覆盖率清单是显式 allowlist，不使用宽泛目录后再选择性排除低覆盖文件。2026-08-20 的最终结果为：行 `96.30%`、分支 `93.42%`、函数 `97.22%`；清单中最低单文件分支覆盖率为 `resource-governor.ts` 的 `90.65%`。受版本控制的完整边界清单见 [TRUSTED-KERNEL-MANIFEST.json](TRUSTED-KERNEL-MANIFEST.json)。

## 纳入覆盖率的可信决策

| 决策面 | 文件 | 分支覆盖率（2026-08-14） |
| --- | --- | ---: |
| HTTP 本地控制授权 | `src/security/local-control.ts` | 95.08% |
| WebSocket 控制握手 | `src/security/control-handshake.ts` | 94.12% |
| 任务状态迁移 | `src/services/task-state-machine.ts` | 95.00% |
| required verification / waiver / snapshot 门禁 | `src/services/verification-gate.ts` | 97.30% |
| reviewer、当前 Profile 与最终验收门禁 | `src/services/acceptance-gate.ts` | 91.67% |
| 离线证据清单与完整性 | `src/services/evidence-bundle-service.ts` | 92.86% |
| 工作区快照规范化、完整性与离线复算 | `src/services/workspace-snapshot-service.ts` | 92.31% |
| 允许/拒绝路径策略 | `src/services/execution-policy-service.ts` | 94.44% |
| 并发、项目串行、队列、限流参数 | `src/services/resource-governor.ts` | 90.65% |
| Token/费用/时间/产物/输出/RSS 预算决策 | `src/services/task-resource-budget-policy.ts` | 95.74% |
| 不可信子进程环境、Provider 凭据和数据库/control secret 拒绝策略 | `src/services/child-environment-policy.ts` | 94.94% |

资源预算的纯决策从 MySQL 适配层 `task-resource-budget-service.ts` 中抽出，服务层只负责加锁、读写计数和持久化阻断事件。这样覆盖率衡量的是所有预算优先级、精确边界和 fail-closed 规则，而不是用数据库 mock 假装执行过 SQL。

## 不以源码覆盖率衡量的边界

以下代码并未被静默排除；其风险指标不适合用单进程源码分支覆盖率代替：

- MySQL 事务适配：`durable-run-lease-service.ts`、`task-resource-budget-service.ts`、`session-manager.ts`、`startup-recovery.ts`。本地故障注入由 `test:trusted-kernel:db-faults` 执行；真实 MySQL、Git 仓库与 fake CLI 的 4 条组合用例覆盖人工/直接执行、暂停替换回滚、项目操作/admission 竞争和 delete/admission 竞争，并由 CI 强制执行。
- OS 进程/ACL 适配：`process-supervisor.ts`、`windows-native-boundaries.ts`、`temp-prompt-files.ts`、`workspace-capture-service.ts`。其中环境授权的纯策略由 `child-environment-policy.ts` 独立纳入策略覆盖，常规生命周期由 `test:trusted-kernel:os-boundaries` 执行；Windows 原生 containment 的 100 轮 stop/abort/timeout/service shutdown 混沌由 `npm run test:windows-chaos` 执行并输出 `test-results/windows-containment-chaos.json`。
- 编排组合层：`agent-orchestrator.ts` 调用上述纯门禁和持久适配；其组合正确性由全量单测及 `test:integration` 验证，不与纯决策覆盖率混算。

新增可信决策时必须加入策略覆盖清单，或在本文件中明确其边界测试、故障模型和可量化验收证据；不能仅因新文件会降低百分比而排除。
