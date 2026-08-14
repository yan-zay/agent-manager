# P0 可信执行内核 v1 验收报告

更新时间：2026-08-14

## 结论

P0-01 至 P0-06 的工程实现与本地可重复门禁已通过；P0-07 的代码、测试和 Linux/Windows 工作流已就绪，但产品总门禁仍等待两类外部证据：

1. 在 GitHub Actions 留存连续 30 次完整 Linux 与 Windows CI 全绿结果；
2. 在用户明确指定的一次性测试仓库、模型预算和验收人范围内，新增完成 30 个真 A/B/C 任务，并证明控制面成功率不低于 95%、零未授权执行、零错误 completed、零孤儿进程、零快照错配。

因此 `direct_execution` 继续默认关闭，只能由用户逐任务主动确认；本报告不把 workflow 文件存在或历史单个真任务等同于上述外部验收已经完成。

## 已通过的本地证据

| 门禁 | 结果 |
| --- | --- |
| 根目录完整 CI 串联 | 1/1 passed（audit → lint → unit → trusted-kernel → build → integration → E2E） |
| 后端单元/边界测试 | 400/400 passed |
| 前端单元测试 | 83/83 passed |
| 隔离浏览器 E2E | 9/9 passed |
| 真实 MySQL + 临时 Git + 假 Codex/P1 集成 | 17/17 passed |
| 可信策略覆盖率 | lines 95.82%、branches 93.23%、functions 96.94% |
| Windows 原生 containment chaos | 100/100 passed；p95 72.97ms、p99 79.51ms |
| Windows 20 并发启动探针 | 4 admitted、16 在 spawn 前有界拒绝 |
| Windows 停止不变量 | 0 orphan、0 late write、0 retry restart、0 monitor failure |
| Production build | backend / frontend passed |
| Lint | 0 errors、0 warnings |
| Dependency audit | root / backend / frontend 均 0 vulnerabilities |

可信内核范围和不同边界采用的证据类型见 [TRUSTED-KERNEL-MANIFEST.json](TRUSTED-KERNEL-MANIFEST.json) 与 [TRUSTED-KERNEL-QUALITY-GATE.md](TRUSTED-KERNEL-QUALITY-GATE.md)。

## P0 交付摘要

- P0-01：A/B/C 默认 Codex 配置、显式风险 consent、最终方案哈希授权、每 run effective 配置快照和设置 hash。
- P0-02：loopback、Host/Origin、本地高熵凭据、写 API/WS 授权、请求体和速率边界。
- P0-03：Unix 进程组、Windows suspended start + Job Object + 私有 ACL、可取消 retry、两类超时、完整 shutdown；RSS 采样随 run 取消，`taskkill` 升级回退有硬截止。
- P0-04：task/project 持久 lease、heartbeat、过期接管、BIGINT fencing、原子 admission/finalizer/recovery/人工验收、delete 与 Git 项目操作竞争边界。
- P0-05：Workspace Snapshot v3、tracked/untracked 原始字节 CAS、required verification/waiver/reviewer 同快照门禁、固定 section 导出和离线复算。
- P0-06：Token、预估 USD、wall-clock、CLI output、workspace artifact、进程 RSS 硬预算；全局/角色/项目队列；有界 DB 获取；全局进程数和聚合 RSS。
- P0-07：版本化可信内核清单、策略覆盖、DB 故障注入、真实 MySQL 竞争、OS 边界、浏览器 E2E、标准 CI 和手工 30x 双平台稳定性工作流。

## 外部验收执行方式

- 手工触发 `.github/workflows/trusted-kernel-stability.yml`；该 workflow 分别矩阵执行 30 次 Linux full CI 与 30 次 Windows 单测/可信内核/build/100 轮 containment chaos，并上传每轮 Windows 报告。
- 真 Agent 任务不得放入普通 PR CI。开始前必须单独确定目标仓库、允许写入路径、总 Token/预估费用、并发、超时和人工验收人；每个任务导出完整证据包。

## P0 之后仍保留的边界

- 导出包无签名，只证明内部自洽，不能认证来源；后续可加入 Ed25519 签名和 key rotation。
- P1 已补齐任务历史正规化、CAS GC/保留、备份恢复、Verification 基线差分及 waiver expiry；仍需真实历史容量和月度生产等价恢复记录。
- ACL、Job Object 和本地凭据不隔离同一 OS 用户身份下的恶意进程。
- 产品仍是本地单实例；跨机器部署仍需要 RBAC、secret 管理和网络分区/split-brain 混沌。
- 费用来自 provider token 和固定价格快照，是预估值而非账单精确值。
