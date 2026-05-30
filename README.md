# AI-Factory Manager (Phase 1)

Local web control panel for AI-Factory multi-agent workflow observation and manual control.

Repository path on this workstation: `D:/WorkSpace/github/agent-manager`.
AI-Factory runtime path read by the Manager: `D:/WorkSpace/AI-Factory`.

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
- **Database**: MySQL `ai_factory` (issues + issues_log tables)

## Features

- Dashboard: Issue pipeline status, worker pool, recent events, D-dispatcher status
- Dashboard: Socket.IO-backed live issue, worker, and event refresh
- Issues: Filterable list, detail view entry, manual state transition with audit logging and GitHub PR merged verification before completion
- Workers: Start/stop/restart B/C workers, managed vs external distinction, Windows taskkill fallback
- Logs: Real-time log streaming via Socket.IO, virtualized rendering, worker/level/keyword filtering
- Requirements: Create request files for A-architect
- Settings: Runtime path, env, MySQL, project config, and script health checks

## Constraints

- Localhost only — not exposed to network
- Phase 1: observation + manual control only, does not replace D-dispatcher
- Uses powershell.exe (not pwsh) for worker management
- All manual state transitions enforce workflow_state rules + affected_rows checks and write audit logs in one DB transaction
