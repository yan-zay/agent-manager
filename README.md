# AI-Factory Manager (Phase 1)

Local web control panel for AI-Factory multi-agent workflow observation and manual control.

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
- Issues: Filterable list, detail view, manual state transition
- Workers: Start/stop/restart B/C workers, managed vs external distinction
- Logs: Real-time log streaming via Socket.IO, worker/level/keyword filtering
- Requirements: Create request files for A-architect

## Constraints

- Localhost only — not exposed to network
- Phase 1: observation + manual control only, does not replace D-dispatcher
- Uses powershell.exe (not pwsh) for worker management
- All state transitions enforce workflow_state rules + affected_rows checks
