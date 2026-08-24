# AI-Factory Manager

AI-Factory Manager 是本地优先的 AI 代码变更保证与决策控制层。它调用现有 coding
agent，而不是重新实现 Agent Harness；每次变更都经过方案、执行、独立验证、审查、
人工决策和最终验收。

## 当前定位

- A/B/C 是可切换角色；默认 A 为 Codex `gpt-5.6-sol / xhigh / fast`，B/C 为 Codex `gpt-5.6-terra / xhigh / default`。
- 默认严格分支模式，执行任务必须绑定已有 Git 仓库；可在创建任务时显式选择受生命周期和磁盘预算约束的托管 worktree。
- “无需人工批准直接执行方案”是显式高风险开关，默认关闭；后端在创建、写入 admission 和 A 实际写入取证后按版本化风险策略评估，高风险在 reviewer 前原子关闭无人值守并回到人工批准，同时将有效授权绑定最终方案哈希。即使方案到达轮次上限仍未收敛，该模式也会使用最新候选方案继续，因此只应在授权测试仓库使用；最终完成仍必须人工验收。
- P1 已提供正规化 artifact、Verification 基线差分、最小 scope/expiry waiver、脱敏可观测性与 SLO、事务化导入、备份恢复、风险策略、任务模板和可选 worktree。
- 长期阶段首批工程底座已提供 Provider Contract、治理/验证包、任务依赖 DAG、context-only 证据引用、draft delivery 准备、历史只读建议和部署能力声明。它不包含持久任务 scheduler、真实 SCM publish 或团队/多实例运行。
- DeepSeek Harness 当前只作为固定版本研究候选展示，`registered=false`、`selectable=false`，不会进入 A/B/C 可选列表或自动安装。
- 详细路线图见 [产品与工程路线图](docs/PRODUCT-ROADMAP.md)；工程证据和外部验收边界见 [P0 验收报告](docs/P0-ACCEPTANCE-REPORT.md)、[P1 验收报告](docs/P1-ACCEPTANCE-REPORT.md)与[长期目标工程底座验收报告](docs/LONG-TERM-ACCEPTANCE-REPORT.md)。整体判断见[当前项目总结](docs/CURRENT-PROJECT-SUMMARY.md)，DeepSeek Harness 的固定版本调研见[专项报告](docs/DEEPSEEK-HARNESS-RESEARCH.md)。

P0、P1 和七项长期底座的本地工程实现不等于产品总验收完成。≥98% 成功率、人工决策/模型调用/模板耗时降幅、95% 故障根因覆盖、连续跨平台 CI、真 Agent 任务和月度生产 RPO/RTO 都需要真实任务或持续运维样本，当前没有把本机测试写成这些指标已经达成。

## 本地启动

要求：Node.js 22+、npm、Git、MySQL 8，以及所有启用角色对应的已登录 Agent CLI；默认配置要求 Codex CLI 可用。

1. 复制环境配置：

   ```powershell
   Copy-Item .env.example .env
   ```

2. 复制并编辑项目配置：

   ```powershell
   Copy-Item control-plane/configs/projects.example.yml control-plane/configs/projects.yml
   ```

3. 编辑 `.env` 中的 MySQL 凭据、允许的项目根目录，以及
   `control-plane/configs/projects.yml` 中的真实仓库路径。

4. 可选：用 Docker 启动 MySQL。

   ```powershell
   docker compose up -d mysql
   ```

5. 安装依赖并启动：

   ```powershell
   npm run setup
   npm run dev
   ```

6. 打开 `http://localhost:5173`。

数据库迁移在后端启动时自动执行；迁移失败会阻止服务启动。

## 验证

```powershell
npm run lint
npm run test
npm run test:trusted-kernel
npm run build
npm --prefix backend run test:integration
npm --prefix backend run test:n-minus-two
npm --prefix backend run benchmark:task-summary
npm run test:e2e
npm run test:windows-chaos
```

浏览器 E2E 使用名称以 `_e2e` 结尾的隔离数据库，绝不能指向业务数据库。

## 安全边界

- 服务只允许绑定 loopback 地址。
- 写 API 和 WebSocket 使用进程级本地控制令牌，并校验浏览器 Origin。
- Agent 执行仍会消耗真实额度并修改绑定仓库；请先在一次性测试仓库验收配置。
- 无人值守模式只跳过方案批准，不跳过独立验证、reviewer 门禁和最终人工验收。
- 导入包中的无人值守开关、历史人工批准和验证豁免均不会在本机恢复为有效授权。
- 任务模板不得携带 `autoExecute` 或 waiver；Verification waiver 必须具有 actor、最小 profile scope、reason 和 expiry。
- 托管 worktree 只清理记录且重新验证过的精确目录；活跃 run 禁止清理，脏现场要求再次确认。
- 数据恢复只写入全新数据库和 artifact 目录；永久 artifact 清理要求离线显式确认。
- Windows 使用 suspended start + 原生 Job Object 和当前 SID 私有 ACL；`taskkill /T /F` 只在可信 runner 无法优雅停止时升级使用。本地令牌和私有 ACL仍不隔离同一 OS 用户 SID 下的恶意进程。
- 任务依赖满足不会自动启动任务；当前没有持久任务级 scheduler。
- 可复用证据只补充上下文，不能继承执行授权、Verification waiver、reviewer 结论或人工验收。
- 草稿交付只在本机准备并记录授权；真实 GitHub/GitLab publish 保持关闭，团队和多实例部署保持 blocked。

## 常用命令

| 命令 | 用途 |
|---|---|
| `npm run dev` | 同时启动前后端开发服务 |
| `npm run test` | 后端与前端单元测试 |
| `npm run build` | 前后端生产构建 |
| `npm run check` | lint、单测和构建 |
| `npm run test:trusted-kernel` | 策略覆盖、数据库故障注入和 OS 边界门禁 |
| `npm --prefix backend run test:integration` | 真实隔离 MySQL、临时 Git、假 Codex 与 P1 生命周期集成 |
| `npm --prefix backend run test:n-minus-two` | schema 13/14 升级到当前版本的门禁 |
| `npm --prefix backend run benchmark:task-summary` | 10,000 条消息 + 100 MiB artifact 摘要 benchmark |
| `npm --prefix backend run data:backup -- --target <dir>` | 创建数据库 + 被引用 artifact 的可校验备份 |
| `npm --prefix backend run data:drill -- --source <backup> --scratch <dir>` | 在全新隔离目标执行恢复机制演练 |
| `npm run test:e2e` | 隔离数据库浏览器 E2E |
| `npm run test:windows-chaos` | 100 轮 Windows 原生 containment 混沌测试 |
