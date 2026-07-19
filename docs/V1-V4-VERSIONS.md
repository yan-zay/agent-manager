# AI-Factory Manager 版本历史 (V1-V4)

本文档总结了 AI-Factory Manager 从 V1 到 V4 的版本演进历史。

---

## 项目概述（V1-V4 时期）

**定位**：Agent 工作流控制塔 — 本地 Web 控制面板，用于观察、调度和管理 AI-Factory 多 Agent 系统。

**仓库路径**：`D:/WorkSpace/github/agent-manager`
**AI-Factory 运行时路径**：`D:/WorkSpace/AI-Factory`

### 技术栈
- **后端**：Node.js + Express + TypeScript + Socket.IO + MySQL
- **前端**：Vue 3 + Vite + Naive UI + Pinia + Vue Router
- **数据库**：MySQL `ai_factory`（issues、issues_log、dispatcher_events、dispatcher_runs、dispatcher_cycles）

### 业务流程（V1-V4 时期）

#### 四大 Agent 角色

| 角色 | 代号 | 职责 |
|------|------|------|
| **A-Architect** | A | 架构师，负责需求分析和任务拆解 |
| **B-Worker** | B | 开发工人，负责代码开发 |
| **C-Reviewer** | C | 审查工人，负责代码审查 |
| **D-Dispatcher** | D | 调度器（本系统），负责全局协调 |

#### Issue 状态机

```
new → ready_dev → dev_ing → ready_review → review_ing → waiting_merge → completed
                                                    ↓
                                              changes_requested → ready_dev（循环）
```

| 当前状态 | 可转换到 | 说明 |
|----------|----------|------|
| `new` | `ready_dev`, `cancelled` | 新 Issue 准备开发或取消 |
| `ready_dev` | `dev_ing` | B-Worker 领取任务开始开发 |
| `dev_ing` | `ready_review`, `blocked` | 开发完成等待审查，或被阻塞 |
| `ready_review` | `review_ing` | C-Worker 领取审查任务 |
| `review_ing` | `waiting_merge`, `changes_requested`, `blocked` | 审查通过等待合并、要求修改、或阻塞 |
| `changes_requested` | `ready_dev` | 要求修改后回到开发队列 |
| `waiting_merge` | `completed`, `blocked` | PR 合并后完成，或合并冲突阻塞 |
| `blocked` | `ready_dev`, `ready_review` | 解除阻塞后回到对应队列 |

**逃逸状态**：任何非终态都可转为 `blocked` 或 `cancelled`
**终态**：`completed` 和 `cancelled`

### 约束（V1-V4 时期）
- 仅限本地运行 — 不暴露到网络
- 使用 powershell.exe（非 pwsh）进行 Worker 管理
- 所有手动状态转换强制执行 workflow_state 规则 + 审计日志（在一个 DB 事务中）
- Dispatcher 默认停止，需要显式启动

---

## V1.0 — 观察与人工控制台

**定位**：本地 Web 控制面板，用于观察和手动控制 AI-Factory 多 Agent 系统。

### 核心功能
- **仪表盘**：Issue 流水线状态、Worker 池、最近事件
- **Issues**：可过滤列表、详情视图、手动状态转换（带审计日志）
- **Workers**：启动/停止/重启 B/C Worker
- **日志**：通过 Socket.IO 实时日志流

### 技术栈
- 后端：Express + TypeScript + Socket.IO + MySQL
- 前端：Vue 3 + Vite + Naive UI + Pinia

### 约束
- 仅限本地运行
- 不替代 D-Dispatcher（旧版 PowerShell 脚本）
- 手动状态转换强制执行 workflow_state 规则

---

## V2.0 — Dispatcher 接管

**日期**：2026-06-01
**定位**：从"观察 + 人工控制台"升级为"调度控制塔"

### 核心变更
- Manager 后端直接实现 D-Dispatcher 主循环
- 不再依赖旧版 `ai_factory_auto_runner.ps1`
- 新增 7 大 Dispatcher 能力

### Dispatcher 七大能力
1. **GitHub Issue 同步**：从 GitHub 拉取 open 状态的 Issue
2. **标签同步**：MySQL 状态 → GitHub `state:*` 标签
3. **Claim 恢复**：恢复过期的 Claim
4. **Changes 恢复**：处理 `changes_requested` 的 Issue
5. **Merge 同步**：检测已合并的 PR
6. **Worker 监督器**：确保 B/C Worker 池存活
7. **队列快照**：捕获并广播队列状态分布

### 新增 API
- `GET/POST /api/v1/dispatcher/*` — Dispatcher 控制接口

### 新增数据库表
- `dispatcher_events` — 调度事件记录

### 测试结果
- 后端测试：33/33 通过
- 前后端构建：成功

---

## V3.0 — 可观测、可配置、可自愈

**日期**：2026-06-01
**定位**：从"调度控制塔"升级为"可靠、可配置、可观测、可自愈的 Agent 工作流控制塔"

### V3-1: 可观测
- `dispatcher_runs` 表：运行历史记录
- `dispatcher_cycles` 表：周期明细记录
- GitHub API 监控：rate limit、剩余额度、reset 时间
- 错误分类统计：401/403/404/410/5xx

### V3-2: 可配置
- `project_configs` 表：项目级配置存储
- 配置项：Dispatcher、Workers、GitHub 参数
- 前端配置编辑器：`/settings/dispatcher` 页面
- 配置校验和持久化

### V3-3: 可自愈
- Stuck Issue 检测：长时间处于某状态的 Issue 自动标记
- Worker 异常恢复：心跳超时自动重启
- 重试策略：指数退避、可配置次数
- 故障告警：GitHub API 错误、Worker 异常、Issue stuck

### V3-4: 稳定性修复
- Dry-run 模式不再写入数据
- Alerts API 修复 offset=0 问题
- 时区统一使用 MySQL NOW(3)
- 配置字段驱动行为（claim_ttl、max_attempts 等）

---

## V4.0 — 完善与增强

**日期**：2026-06-02
**定位**：完善现有功能，增强用户体验

### 新增功能
1. **Preflight Center**：Dispatcher 启动前的 8 项环境检查
2. **Issue 生命周期详情**：完整 Issue 视图，包含时间线、事件、手动操作
3. **Dispatcher 运行回放**：运行详情包含周期、事件、Dry-Run 指示器
4. **Alerts 可信度**：指纹去重、确认/忽略、首次/末次出现时间
5. **项目配置中心**：7 个配置分区、导出、有效配置视图
6. **Playwright 冒烟测试**：8 个页面的自动化测试

### 新增 API
- `/api/v1/preflight` — 预检检查
- `/api/v1/projects/:id/config/export` — 配置导出
- `/api/v1/alerts/:id/ack` — 告警确认
- `/api/v1/alerts/:id/ignore` — 告警忽略
- `/api/v1/workers/:id` — Worker 删除
- `/api/v1/workers/:id/logs` — Worker 日志

### 新增数据库表
- `workflow_alerts` — 增强告警表（source、fingerprint、first_seen_at 等）
- `worker_health_events` — Worker 健康事件追踪

### 测试结果
- 后端单元测试：164/164 通过
- 前后端构建：成功
- Playwright 冒烟测试：8 个页面通过

---

## 版本演进总结

| 版本 | 定位 | 核心变更 |
|------|------|----------|
| V1 | 观察与人工控制台 | 基础 Dashboard、Issues、Workers、日志 |
| V2 | 调度控制塔 | Dispatcher 主循环集成、7 大能力 |
| V3 | 可靠、可配置、可自愈 | 可观测性、配置中心、自愈能力、稳定性修复 |
| V4 | 完善与增强 | Preflight、Issue 生命周期、运行回放、告警可信度 |

---

## 已知问题（V4 遗留）

1. **Playwright 测试**：需要两个服务器同时运行，尚未集成到 CI
2. **配置迁移**：现有部署需要执行 ALTER TABLE 语句
3. **GitHub API 速率限制**：Preflight 检查可能消耗速率限制
4. **Worker 日志**：日志文件清理是尽力而为

---

## 回滚方式

```bash
# 回滚到 V3.0 基线
git reset --hard 0339b2b

# 数据库回滚（安全，无数据丢失）
ALTER TABLE workflow_alerts DROP COLUMN IF EXISTS source;
ALTER TABLE workflow_alerts DROP COLUMN IF EXISTS fingerprint;
-- ... 其他列
```
