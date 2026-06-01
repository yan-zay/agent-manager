# 分支规则

**生效日期**: 2026-06-01

## 分支结构

| 分支 | 用途 | 保护级别 |
|------|------|----------|
| `master` | 稳定封版版本，只接受从 dev 合并 | 高 |
| `dev` | 日常开发、优化、重构 | 低 |
| `feature/*` | 大型重构或高风险实验（从 dev 拉取） | 临时 |

## 当前状态

- `master` → `v2.0-dispatcher-baseline` (封版)
- `dev` → 活跃开发分支

## 开发流程

1. **所有开发默认在 `dev` 上进行**
2. 每轮改动的最小验收：
   - `cd backend && npm test` — 通过
   - `cd backend && npm run build` — 通过
   - `cd frontend && npm run build` — 通过
   - 关键页面可打开（Dashboard、Dispatcher）
   - Dispatcher 默认 stopped，不能冷启动就真实调度
3. 每完成一个小阶段就 commit，不追求一次完美大提交
4. 当 `dev` 累积到稳定节点，合并回 `master` 并打 tag（如 `v2.1.0`）

## 安全底线

| 规则 | 说明 |
|------|------|
| master 永远可用 | 只接受已验收的合并 |
| 数据库 schema 变更 | 必须写 SQL 文件（`backend/schema/`） |
| Dispatcher 默认 stopped | 不能冷启动就真实调度 |
| 真实写操作 | 必须有 dry-run 或明确开关 |
| 大改可回滚 | 每次大改前后都能回滚到一个 commit |

## Agent 工作约定

- 执行 agent 默认 checkout `dev` 分支
- 开发完成后在 `dev` 上 commit
- 不直接 push `master`
- 合并到 `master` 需要人工确认
