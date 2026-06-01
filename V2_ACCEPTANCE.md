# V2.0 Dispatcher Takeover — Acceptance Report

**Date**: 2026-06-01
**Commit**: c9b1a11
**Tag**: v2.0-dispatcher-baseline
**Issue**: #14 (Dispatcher takeover)
**PR**: #15 (V2 dispatcher takeover baseline)
**Status**: 封版候选

---

## 1. 版本概述

V2 把 agent-manager 从"观察 + 人工控制台"升级为"调度控制塔"。Manager 后端直接实现 D-dispatcher 主循环，不再依赖旧版 `ai_factory_auto_runner.ps1`。

## 2. 构建验证

| 检查项 | 命令 | 结果 |
|--------|------|------|
| Backend tests | `cd backend && npm test` | 33/33 pass |
| Backend build | `cd backend && npm run build` | success |
| Frontend build | `cd frontend && npm run build` | success |

## 3. 数据库 Schema

### 已有表 (无变更)

- `issues` — Issue 镜像 + 工作流状态机 + 原子 claim 锁
- `issues_log` — 审计日志

### 新增表

```sql
-- backend/schema/03-dispatcher-events.sql
CREATE TABLE IF NOT EXISTS dispatcher_events (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  run_id VARCHAR(64) NULL,
  project_id VARCHAR(64) NOT NULL,
  level VARCHAR(16) NOT NULL DEFAULT 'info',
  category VARCHAR(64) NOT NULL,
  message TEXT NOT NULL,
  payload_json JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_run_time (run_id, created_at),
  KEY idx_project_cat_time (project_id, category, created_at),
  KEY idx_level_time (level, created_at)
);
```

## 4. 新增 API 清单

| Method | Path | 说明 |
|--------|------|------|
| GET | `/api/v1/dispatcher/status` | Dispatcher 状态 |
| POST | `/api/v1/dispatcher/start` | 启动 dispatcher |
| POST | `/api/v1/dispatcher/stop` | 停止 dispatcher |
| POST | `/api/v1/dispatcher/pause` | 暂停 |
| POST | `/api/v1/dispatcher/resume` | 恢复 |
| POST | `/api/v1/dispatcher/run-once` | 执行一次 (dry-run/real) |
| GET | `/api/v1/dispatcher/events` | 事件列表 |
| GET | `/api/v1/dispatcher/config` | 配置 |
| GET | `/api/v1/dispatcher/queue` | 队列快照 |

## 5. 新增文件清单

### Backend (15 files)

```
backend/schema/03-dispatcher-events.sql
backend/src/routes/dispatcher.ts
backend/src/services/dispatcher/
  dispatcher-types.ts
  dispatcher-events.ts
  dispatcher-events.test.ts
  dispatcher-lock.ts
  dispatcher-loop.ts
  dispatcher-service.ts
  github-helpers.ts
  github-helpers.test.ts
  github-sync-service.ts
  label-sync-service.ts
  claim-recovery-service.ts
  changes-recovery-service.ts
  merge-sync-service.ts
  worker-supervisor-service.ts
  queue-snapshot-service.ts
  queue-snapshot-service.test.ts
```

### Frontend (1 file)

```
frontend/src/views/DispatcherView.vue
```

### Modified (10 files)

```
AGENTS.md
backend/src/index.ts
backend/src/routes/dashboard.ts
backend/src/services/heartbeat-service.ts
backend/src/services/worker-service.ts
backend/src/ws/index.ts
frontend/src/components/layout/SideNav.vue
frontend/src/composables/useApi.ts
frontend/src/router/index.ts
frontend/src/views/DashboardView.vue
```

## 6. 已修复的 Code Review 问题

| 级别 | 问题 | 修复 |
|------|------|------|
| P0 | MySQL GET_LOCK 连接级锁 | 改用专用连接持有锁 |
| P0 | Worker supervisor projectId 过滤失效 | 添加 projectId 字段 |
| P1 | Dashboard 用旧文件锁检测 D 状态 | 改用 getDispatcherStatus() |
| P1 | runOnce 污染全局状态 | 添加 updateGlobals 参数 |
| P1 | dispatcher_events 表不存在时静默失败 | 添加首次告警 |
| P1 | PR 冲突检测逻辑错误 | 改用 mergeable_state |
| P1 | 缺少统一错误中间件 | 添加 Express error handler |
| P2 | Label sync fetch 无超时 | 改用 githubFetch helper |
| P2 | WebSocket 事件广播不统一 | 统一广播到 dispatcher room |
| P2 | Dispatcher 测试缺失 | 新增 21 个测试 |

## 7. 已知风险

1. **GitHub Issue 已删除 (410)**: 部分旧 Issue 已在 GitHub 删除，label 同步会失败但不影响其他 Issue
2. **GitHub rate limit**: 未做细粒度控制，大量同步时可能触发限制
3. **Worker supervisor**: 仅管理 managed worker，external worker 只读展示
4. **dispatcher_events 表**: 需手动执行 SQL 创建，代码中有告警提示

## 8. 回滚方式

如需回退到 V1 观察模式：

1. 不启动 dispatcher 即可（默认不自动启动）
2. 旧版 `ai_factory_auto_runner.ps1` 仍可独立运行
3. 所有原有 API 继续工作，无破坏性变更

## 9. 环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `AI_FACTORY_MANAGER_DISPATCHER_AUTO_START` | 自动启动 dispatcher | false |
| `AI_FACTORY_MANAGER_DISPATCHER_INTERVAL_SECONDS` | 循环间隔 | 30 |
| `AI_FACTORY_MANAGER_DISPATCHER_DRY_RUN` | dry-run 模式 | false |

## 10. 启动方式

```bash
# 方式一：API 启动
curl -X POST http://localhost:3001/api/v1/dispatcher/start \
  -H "Content-Type: application/json" \
  -d '{"project_id": "ZTSB", "dry_run": false}'

# 方式二：环境变量自动启动
AI_FACTORY_MANAGER_DISPATCHER_AUTO_START=true npm run dev

# 方式三：前端页面
# 访问 http://localhost:5173/dispatcher → 点击 Start
```
