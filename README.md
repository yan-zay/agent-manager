# AI-Factory Manager

Agent 工作流控制塔 — 本地 Web 控制面板，用于观察、调度和管理 AI-Factory 多 Agent 系统。

Repository path: `D:/WorkSpace/github/agent-manager`
AI-Factory runtime path: `D:/WorkSpace/AI-Factory`

## Quick Start

### Prerequisites
- Node.js 20+
- MySQL environment variables set: `AI_FACTORY_MYSQL_HOST`, `AI_FACTORY_MYSQL_PORT`, `AI_FACTORY_MYSQL_DATABASE`, `AI_FACTORY_MYSQL_USER`, `AI_FACTORY_MYSQL_PASSWORD`
- GitHub token: `GH_TOKEN` or `GITHUB_TOKEN`

### Backend
```bash
cd backend
npm install
npm run dev
npm test
npm run build
```

### Frontend
```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` (or the Vite dev URL shown in terminal).

## API

Base: `http://localhost:3001/api/v1`
Health: `http://localhost:3001/api/health`

## Architecture

- **Backend**: Node.js + Express + TypeScript + Socket.IO + MySQL
- **Frontend**: Vue 3 + Vite + Naive UI + Pinia + Vue Router
- **Database**: MySQL `ai_factory` (issues, issues_log, dispatcher_events, dispatcher_runs, dispatcher_cycles)

## Features

### Core
- **Dashboard**: Issue pipeline status, worker pool, recent events, Dispatcher status
- **Issues**: Filterable list, detail view, manual state transition with audit logging
- **Workers**: Start/stop/restart B/C workers, managed vs external distinction
- **Logs**: Real-time log streaming via Socket.IO, virtualized rendering, filtering

### Dispatcher (V2+)
- **Dispatcher**: D-dispatcher 主循环直接集成到 Manager 后端
- **Dispatcher Control**: Start/stop/pause/resume, dry-run 模式
- **Dispatcher Events**: 调度事件记录和查询
- **Queue Snapshot**: 队列快照和状态追踪

### GitHub Integration
- **GitHub Sync**: Issue 状态同步、Label 同步
- **PR Merge Detection**: PR 合并检测和状态更新
- **Claim Recovery**: Worker claim 恢复和超时处理

## Constraints

- Localhost only — not exposed to network
- Uses powershell.exe (not pwsh) for worker management
- All manual state transitions enforce workflow_state rules + audit logs in one DB transaction
- Dispatcher defaults to stopped, requires explicit start

## Versioning

- `master` — stable releases only
- `dev` — active development
- See [docs/BRANCHING.md](docs/BRANCHING.md) for branching rules
