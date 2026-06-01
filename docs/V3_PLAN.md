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

## V3-1: 可观测

**目标**: 出了问题能解释、能回放

### 数据库

```sql
-- 运行历史表
CREATE TABLE IF NOT EXISTS dispatcher_runs (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  run_id VARCHAR(64) NOT NULL UNIQUE,
  project_id VARCHAR(64) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'running',
  started_at DATETIME(3) NOT NULL,
  stopped_at DATETIME(3) NULL,
  duration_ms INT NULL,
  cycle_count INT DEFAULT 0,
  action_count INT DEFAULT 0,
  error_count INT DEFAULT 0,
  stopped_by VARCHAR(64) NULL,
  stop_reason TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_project_time (project_id, started_at)
);

-- 周期明细表
CREATE TABLE IF NOT EXISTS dispatcher_cycles (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  run_id VARCHAR(64) NOT NULL,
  cycle_index INT NOT NULL,
  started_at DATETIME(3) NOT NULL,
  duration_ms INT NULL,
  actions_taken INT DEFAULT 0,
  errors INT DEFAULT 0,
  queue_snapshot JSON NULL,
  error_details JSON NULL,
  KEY idx_run_cycle (run_id, cycle_index)
);
```

### API

| Method | Path | 说明 |
|--------|------|------|
| GET | `/api/v1/dispatcher/runs` | 运行历史列表 |
| GET | `/api/v1/dispatcher/runs/:runId` | 单次运行详情 |
| GET | `/api/v1/dispatcher/runs/:runId/cycles` | 周期明细 |

### 前端

- `/dispatcher/runs` 页面：运行历史列表，支持按项目、状态、时间筛选
- `/dispatcher/runs/:runId` 页面：单次运行详情，周期耗时图表，错误详情

### GitHub API 监控

- 显示 rate limit、剩余额度、reset 时间
- 记录 401/403/404/410/5xx 分类统计
- 对 GitHub 调用加退避和失败策略

### 验收标准

- [ ] dispatcher_runs 表创建成功
- [ ] dispatcher_cycles 表创建成功
- [ ] 启动/停止 dispatcher 自动记录 run
- [ ] 每个 cycle 自动记录明细
- [ ] 前端可查看运行历史
- [ ] 前端可查看单次运行的 cycle 明细
- [ ] GitHub API 错误有统计和告警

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
