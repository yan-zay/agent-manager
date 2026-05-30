# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

AI-Factory Manager — a local-only web control panel for observing and manually controlling an AI-Factory multi-agent system. The AI-Factory has four agent roles (A-Architect, B-Worker, C-Reviewer, D-Dispatcher) that collaborate on GitHub issues through a state-machine workflow. This Manager reads external state from the filesystem (`D:/WorkSpace/AI-Factory/`) and MySQL.

Current Manager repository path on this workstation: `D:/WorkSpace/github/agent-manager`.

Phase 1: observation + manual control only. Does not replace the D-Dispatcher.

## Commands

### Backend (from `backend/`)
```bash
npm install
npm run dev          # tsx watch — hot-reload dev server on :3001
npm test             # node:test via tsx, focused backend unit coverage
npm run build        # tsc → dist/
npm start            # node dist/index.js
```

### Frontend (from `frontend/`)
```bash
npm install
npm run dev          # vite dev server on :5173, proxies /api and /socket.io to :3001
npm run build        # vue-tsc && vite build
npm run preview      # vite preview of production build
```

### Tests
Backend has a small `node:test` suite run through `tsx --test "src/**/*.test.ts"` covering request validation, state-machine rules, and log parsing. Frontend validation is currently build/typecheck via `npm run build`.

## Architecture

```
backend/                    Express + TypeScript (CommonJS, ES2022)
  src/
    index.ts                Entry — Express + Socket.IO setup, mounts routes
    config.ts               Loads MySQL creds from env vars, projects from YAML
    db.ts                   mysql2/promise pool, query/queryOne/execute helpers
    routes/                 Express routers mounted at /api/v1/*
    services/               Business logic (issue state machine, worker mgmt, heartbeat)
    ws/                     Socket.IO event handlers + dashboard/issue/worker broadcast helpers
    utils/                  paths.ts (hardcoded D:/WorkSpace/AI-Factory paths), result.ts (API envelope), http.ts, yaml.ts

frontend/                   Vue 3 + Vite (ESM, ES2022)
  src/
    main.ts                 App bootstrap — installs Naive UI, Pinia, Router
    views/                  Page-level components (lazy-loaded routes)
    components/             Reusable UI (layout/, dashboard/, issues/)
    stores/                 Pinia composition-style stores (dashboard, issues, workers, logs)
    composables/            useApi.ts (typed fetch wrapper), useSocket.ts (Socket.IO client)
    router/index.ts         HTML5 history mode, all routes lazy-loaded
```

## Key Patterns

- **API envelope**: All REST responses use `{ success, data?, error?, meta? }` from `backend/src/utils/result.ts`.
- **No ORM**: All DB access is hand-written parameterized SQL via `mysql2`. Tables: `issues`, `issues_log`.
- **State machine**: Issue workflow transitions are enforced in `backend/src/services/issue-service.ts`. Valid transitions: `new→ready_dev→dev_ing→ready_review→review_ing→waiting_merge→completed`, with `blocked`/`cancelled` as escape states.
- **Manual transition audit**: Manual transitions update `issues` and insert `issues_log` inside one MySQL transaction. `waiting_merge -> completed` verifies the associated GitHub PR is merged before the transition.
- **Worker management**: B/C workers are spawned via `powershell.exe` (not `pwsh`). Stop uses Windows `taskkill.exe /T /F` as a fallback before removing Manager registry entries. Worker state is discovered from heartbeat JSON files and log files on disk under `D:/WorkSpace/AI-Factory/`.
- **Real-time**: Socket.IO for dashboard updates (`dashboard:subscribe`), issue/worker change notifications, and log tailing (`logs:subscribe`). Frontend composables in `useSocket.ts`.
- **Config**: MySQL via env vars (`AI_FACTORY_MYSQL_*`), projects via YAML at the path defined in `backend/src/utils/paths.ts`.

## Environment Variables

| Variable | Purpose |
|----------|---------|
| `AI_FACTORY_MYSQL_HOST/PORT/DATABASE/USER/PASSWORD` | MySQL connection (all required) |
| `AI_FACTORY_MANAGER_PORT` | Backend listen port (default: 3001) |
| `AI_FACTORY_MANAGER_HOST` | Backend listen host (default: localhost) |
| `GH_TOKEN` or `GITHUB_TOKEN` | GitHub API access |

## Constraints

- Localhost only — not exposed to network
- Windows-specific: uses `powershell.exe` for process spawning
- No migration files — assumes `issues` and `issues_log` tables already exist in MySQL
