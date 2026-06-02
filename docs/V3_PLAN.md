# V3 开发计划

**目标**: 从"D-dispatcher 接管成功"升级为"可靠、可配置、可观测、可自愈的 Agent 工作流控制塔"

**开始日期**: 2026-06-01
**当前分支**: dev

---

## V3-0: 开发卫生 ✅

**目标**: 清理工作区，建立开发基础

- [x] 清理未提交文件（package.json, .gitignore）
- [x] 更新 README.md（移除过时的 Phase 1 描述）
- [x] 创建分支规则文档（docs/BRANCHING.md）
- [x] 创建 V3 计划文档（本文档）

---

## V3-1: 可观测 ✅

**目标**: 出了问题能解释、能回放

### 数据库

- [x] `dispatcher_runs` 表创建成功
- [x] `dispatcher_cycles` 表创建成功

### API

| Method | Path | 说明 | 状态 |
|--------|------|------|------|
| GET | `/api/v1/dispatcher/runs` | 运行历史列表 | ✅ |
| GET | `/api/v1/dispatcher/runs/:runId` | 单次运行详情 | ✅ |
| GET | `/api/v1/dispatcher/runs/:runId/cycles` | 周期明细 | ✅ |
| GET | `/api/v1/dispatcher/github-stats` | GitHub API 统计 | ✅ |

### GitHub API 监控

- [x] 显示 rate limit、剩余额度、reset 时间
- [x] 记录 401/403/404/410/5xx 分类统计
- [x] githubFetchWithRetry 已加退避（1s/2s/3s）
- [ ] 部分服务（merge-sync、github-service）仍直接调用 fetch，未纳入监控

### 验收标准

- [x] dispatcher_runs 表创建成功
- [x] dispatcher_cycles 表创建成功
- [x] 启动/停止 dispatcher 自动记录 run
- [x] 每个 cycle 自动记录明细
- [x] GitHub API 错误有统计和告警

### 前端（待实现）

- [ ] `/dispatcher/runs` 页面：运行历史列表
- [ ] `/dispatcher/runs/:runId` 页面：单次运行详情

---

## V3-2: 可配置

**目标**: 不用改代码或环境变量就能管理项目

### 数据库

```sql
-- 项目配置表
CREATE TABLE IF NOT EXISTS project_configs (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  project_id VARCHAR(64) NOT NULL UNIQUE,
  config_json JSON NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  updated_by VARCHAR(64) NULL
);
```

### 配置项

```json
{
  "dispatcher": {
    "interval_seconds": 30,
    "dry_run": false,
    "auto_start": false
  },
  "workers": {
    "b_count": 2,
    "c_count": 2,
    "claim_ttl_seconds": 300,
    "max_attempts": 3
  },
  "github": {
    "rate_limit_threshold": 100,
    "retry_max": 3,
    "retry_backoff_ms": 1000
  }
}
```

### API

| Method | Path | 说明 |
|--------|------|------|
| GET | `/api/v1/projects/:projectId/config` | 获取项目配置 |
| PUT | `/api/v1/projects/:projectId/config` | 更新项目配置 |
| POST | `/api/v1/projects/:projectId/config/validate` | 校验配置 |

### 前端

- `/settings/dispatcher` 页面：项目级配置编辑器
- 配置校验：启动 dispatcher 前检查配置合法性
- 配置持久化：保存到数据库，不再散落在 env/YAML/默认值

### 验收标准

- [ ] project_configs 表创建成功
- [ ] API 可读写项目配置
- [ ] 配置有校验逻辑
- [ ] 前端可编辑配置
- [ ] Dispatcher 从数据库读取配置
- [ ] Worker 数量从配置读取

---

## V3-3: 可自愈

**目标**: 异常能检测、能恢复、能告警

### Stuck Issue 检测

- 长时间 `dev_ing`（超过阈值）→ 标记为 stuck
- 长时间 `review_ing`（超过阈值）→ 标记为 stuck
- 长时间 `waiting_merge`（超过阈值）→ 标记为 stuck
- 自动发送告警事件

### Worker 异常恢复

- Worker 心跳超时 → 自动重启
- Worker 连续失败 → 暂停接单，等待人工干预
- Worker crash → 自动重新启动（可配置次数）

### 重试策略

- Issue 失败 → 自动重试（可配置次数）
- 重试间隔递增（指数退避）
- 超过重试次数 → 标记为 blocked，等待人工

### 故障告警

- GitHub API 错误 → 告警
- Worker 异常 → 告警
- Issue stuck → 告警
- Dispatcher 循环错误 → 告警

### E2E 验收自动化

- Playwright 页面验收：Dashboard、Dispatcher、Issues、Workers
- 后端补 dispatcher-loop、worker-supervisor、merge-sync 的集成测试
- 自动验收 checklist 脚本

### 验收标准

- [ ] Stuck issue 检测逻辑完成
- [ ] Worker 心跳超时自动重启
- [ ] Issue 失败自动重试
- [ ] 故障事件有记录和告警
- [ ] E2E 测试覆盖关键页面
- [ ] 集成测试覆盖核心服务

---

## V4 规划（未来）

从"单项目控制塔"升级为多项目、多仓库、策略化调度平台：

- 多项目 onboarding 向导
- 多 repo / 多 branch 工作流
- A-Architect 需求拆解接入，自动从需求生成 GitHub Issues
- 优先级调度、依赖关系、并发限制
- Agent 策略引擎：哪些任务自动做，哪些必须人工审批
- 通知系统：桌面通知、Webhook、企业微信/飞书可选
- 项目健康度：吞吐量、平均完成时间、失败率、blocked 原因统计

---

## V5 规划（远期）

半自治研发操作系统：

- 完整 SDLC：需求、开发、审查、测试、发布、回滚
- 多模型/多 agent 编排，支持不同 agent 能力画像
- 自动评估 agent 质量：成功率、返工率、耗时、成本
- 沙箱执行和权限系统：文件、GitHub、命令、密钥分级授权
- 自动生成周报/迭代报告/风险报告
- 分布式 worker，可在多机器运行
- 从本地工具演进到团队级控制台

---

## 安全底线

| 规则 | 说明 |
|------|------|
| master 永远可用 | 只接受已验收的合并 |
| 数据库 schema 变更 | 必须写 SQL 文件（`backend/schema/`） |
| Dispatcher 默认 stopped | 不能冷启动就真实调度 |
| 真实写操作 | 必须有 dry-run 或明确开关 |
| 大改可回滚 | 每次大改前后都能回滚到一个 commit |
