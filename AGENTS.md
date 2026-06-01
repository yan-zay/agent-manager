# AGENTS.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

AI-Factory Manager — a local-only web control panel for observing and manually controlling an AI-Factory multi-agent system. The AI-Factory has four agent roles (A-Architect, B-Worker, C-Reviewer, D-Dispatcher) that collaborate on GitHub issues through a state-machine workflow. This Manager reads external state from the filesystem (`D:/WorkSpace/AI-Factory/`) and MySQL.

Current Manager repository path on this workstation: `D:/WorkSpace/github/agent-manager`.

**V2**: Manager now directly implements the D-Dispatcher loop in TypeScript. The old `ai_factory_auto_runner.ps1` is no longer needed as the primary dispatcher. B/C workers still use PowerShell runner scripts.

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
      dispatcher/           V2 D-dispatcher service (replaces ai_factory_auto_runner.ps1)
        dispatcher-types.ts     Type definitions
        dispatcher-events.ts    Event bus (ring buffer + DB + WebSocket)
        dispatcher-lock.ts      MySQL GET_LOCK singleton
        dispatcher-loop.ts      Main orchestration loop
        dispatcher-service.ts   Public API barrel export
        github-sync-service.ts  GitHub Issue → MySQL sync
        github-helpers.ts       GitHub API helpers
        label-sync-service.ts   MySQL state → GitHub label sync
        claim-recovery-service.ts   Expired claim recovery
        changes-recovery-service.ts changes_requested processing
        merge-sync-service.ts   PR merge detection → completed
        worker-supervisor-service.ts B/C worker pool management
        queue-snapshot-service.ts   Queue state snapshot
    ws/                     Socket.IO event handlers + dashboard/issue/worker broadcast helpers
    utils/                  paths.ts (hardcoded D:/WorkSpace/AI-Factory paths), result.ts (API envelope), http.ts, yaml.ts
  schema/                   SQL schema files
    01-issues-table.sql
    02-issues-log.sql
    03-dispatcher-events.sql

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
| `AI_FACTORY_MANAGER_DISPATCHER_AUTO_START` | Auto-start dispatcher on boot (default: false) |
| `AI_FACTORY_MANAGER_DISPATCHER_INTERVAL_SECONDS` | Dispatcher cycle interval (default: 30) |
| `AI_FACTORY_MANAGER_DISPATCHER_DRY_RUN` | Start dispatcher in dry-run mode (default: false) |

## Constraints

- Localhost only — not exposed to network
- Windows-specific: uses `powershell.exe` for process spawning
- No migration files — assumes `issues` and `issues_log` tables already exist in MySQL

## V2 Dispatcher

The D-Dispatcher is now implemented in TypeScript at `backend/src/services/dispatcher/`. It replaces the old PowerShell `ai_factory_auto_runner.ps1` as the primary dispatcher.

### Dispatcher Capabilities

1. **GitHub Issue Sync**: Pulls open issues from GitHub, upserts to MySQL `issues` table
2. **Label Sync**: Syncs MySQL `workflow_state` to GitHub `state:*` labels
3. **Claim Recovery**: Recovers expired claims (`dev_ing`→`ready_dev`, `review_ing`→`ready_review`)
4. **Changes Recovery**: Processes `changes_requested` issues (re-promote or block if max attempts exceeded)
5. **Merge Sync**: Detects merged PRs, transitions `waiting_merge`→`completed`
6. **Worker Supervisor**: Ensures B/C worker pool is alive (managed workers only)
7. **Queue Snapshot**: Captures and broadcasts queue state distribution

### Dispatcher API

- `GET /api/v1/dispatcher/status` — Current dispatcher status
- `POST /api/v1/dispatcher/start` — Start dispatcher loop
- `POST /api/v1/dispatcher/stop` — Stop dispatcher loop
- `POST /api/v1/dispatcher/pause` — Pause dispatcher
- `POST /api/v1/dispatcher/resume` — Resume dispatcher
- `POST /api/v1/dispatcher/run-once` — Execute one cycle (dry-run by default)
- `GET /api/v1/dispatcher/events` — Get recent dispatcher events
- `GET /api/v1/dispatcher/config` — Get dispatcher config
- `GET /api/v1/dispatcher/queue` — Get queue snapshot

### WebSocket Events

- `dispatcher:subscribe` / `dispatcher:unsubscribe` — Client subscription
- `dispatcher:status` — Status updates
- `dispatcher:event` — Individual dispatcher events
- `dispatcher:queue` — Queue snapshot updates
- `dispatcher:cycle-start` / `dispatcher:cycle-end` — Cycle lifecycle
- `dispatcher:error` — Error notifications

### Database

New table: `dispatcher_events` (schema at `backend/schema/03-dispatcher-events.sql`)
