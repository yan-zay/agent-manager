import fs from 'fs';
import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import { getDefaultProjectId } from '../config';
import { tailLogFile, parseLogLine, resolveLogPath } from '../services/log-stream-service';
import { getAllWorkers } from '../services/worker-service';
import { getIssuesByState, IssueRow } from '../services/issue-service';
import { getRecentEvents } from '../services/issue-log-service';
import { subscribeDispatcher, setBroadcastCallback, getDispatcherStatus } from '../services/dispatcher/dispatcher-service';

interface LogSubscription {
  socketId: string;
  workerId: string;
  stop: () => void;
}

interface EmitTarget {
  emit(event: string, ...args: unknown[]): unknown;
}

const logSubscriptions: LogSubscription[] = [];
const dashboardSubscriptions = new Map<string, Set<string>>();
let ioServer: Server | null = null;

async function loadDashboardSnapshot(projectId: string) {
  const [states, events, workers] = await Promise.all([
    getIssuesByState(projectId),
    getRecentEvents(projectId, 20),
    getAllWorkers(),
  ]);

  const dispatcherStatus = getDispatcherStatus();
  const dispatcherRunning = dispatcherStatus.status === 'running' || dispatcherStatus.status === 'paused';

  return {
    projectId,
    states,
    events,
    workers,
    dispatcherRunning,
    dispatcherStatus: dispatcherStatus.status,
  };
}

async function emitDashboardSnapshot(target: EmitTarget, projectId: string) {
  const snapshot = await loadDashboardSnapshot(projectId);

  target.emit('dashboard:update', {
    projectId,
    states: snapshot.states,
    workers: snapshot.workers,
    dispatcherRunning: snapshot.dispatcherRunning,
    dispatcherStatus: snapshot.dispatcherStatus,
  });

  target.emit('dashboard:events', {
    projectId,
    events: snapshot.events,
  });
}

export async function publishDashboard(projectId: string): Promise<void> {
  if (!ioServer) return;
  const room = ioServer.to(`dashboard:${projectId}`);
  await emitDashboardSnapshot(room, projectId);
}

export async function publishIssueChanged(issue: IssueRow, logId?: number): Promise<void> {
  if (!ioServer) return;

  ioServer.emit('issue:changed', { issue, logId });
  ioServer.emit('issue-log:new', {
    projectId: issue.project_id,
    issueId: issue.id,
    logId,
  });

  await publishDashboard(issue.project_id);
}

export async function publishWorkersChanged(projectId?: string): Promise<void> {
  if (!ioServer) return;

  const workers = await getAllWorkers();
  const dispatcherStatus = getDispatcherStatus();
  const dispatcherRunning = dispatcherStatus.status === 'running' || dispatcherStatus.status === 'paused';

  ioServer.emit('worker:changed', {
    projectId,
    workers,
    dispatcherRunning,
    dispatcherStatus: dispatcherStatus.status,
  });

  const projects = new Set(dashboardSubscriptions.keys());
  if (projectId) projects.add(projectId);
  await Promise.all(Array.from(projects).map(p => publishDashboard(p)));
}

function addDashboardSubscription(projectId: string, socketId: string): void {
  const subscribers = dashboardSubscriptions.get(projectId) || new Set<string>();
  subscribers.add(socketId);
  dashboardSubscriptions.set(projectId, subscribers);
}

function removeDashboardSubscription(projectId: string, socketId: string): void {
  const subscribers = dashboardSubscriptions.get(projectId);
  if (!subscribers) return;

  subscribers.delete(socketId);
  if (subscribers.size === 0) {
    dashboardSubscriptions.delete(projectId);
  }
}

function removeAllDashboardSubscriptions(socketId: string): void {
  for (const projectId of Array.from(dashboardSubscriptions.keys())) {
    removeDashboardSubscription(projectId, socketId);
  }
}

export function setupWebSocket(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: { origin: true },
    serveClient: false,
  });
  ioServer = io;

  io.on('connection', (socket: Socket) => {
    console.log(`[ws] Client connected: ${socket.id}`);

    socket.on('dashboard:subscribe', async (data: { projectId: string }) => {
      try {
        const projectId = data?.projectId || getDefaultProjectId();
        addDashboardSubscription(projectId, socket.id);
        socket.join(`dashboard:${projectId}`);
        await emitDashboardSnapshot(socket, projectId);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        socket.emit('dashboard:error', { message });
      }
    });

    socket.on('dashboard:unsubscribe', (data: { projectId: string }) => {
      if (data?.projectId) {
        socket.leave(`dashboard:${data.projectId}`);
        removeDashboardSubscription(data.projectId, socket.id);
      }
    });

    socket.on('logs:subscribe', async (data: { workerId: string }) => {
      const workerId = data.workerId;

      // Prevent duplicate subscriptions
      const existing = logSubscriptions.filter(
        s => s.socketId === socket.id && s.workerId === workerId
      );
      for (const sub of existing) {
        sub.stop();
        const idx = logSubscriptions.indexOf(sub);
        if (idx !== -1) logSubscriptions.splice(idx, 1);
      }

      const logPath = resolveLogPath(workerId);

      if (!logPath) {
        socket.emit('log:error', { message: `No log file found for worker: ${workerId}` });
        return;
      }

      // Send recent lines (last 100)
      try {
        const content = await fs.promises.readFile(logPath, 'utf-8');
        const lines = content.split('\n').filter((l: string) => l.trim()).slice(-100);
        for (const line of lines) {
          socket.emit('log:line', parseLogLine(line, workerId));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        socket.emit('log:error', { message: `Failed to read log file: ${message}` });
        return;
      }

      // Start tailing
      const stop = tailLogFile(
        logPath,
        workerId,
        (parsedLine) => {
          socket.emit('log:line', parsedLine);
        },
        (err) => {
          socket.emit('log:error', { message: err.message });
        }
      );

      logSubscriptions.push({ socketId: socket.id, workerId, stop });
    });

    socket.on('logs:unsubscribe', (data: { workerId: string }) => {
      const idx = logSubscriptions.findIndex(
        s => s.socketId === socket.id && s.workerId === data.workerId
      );
      if (idx !== -1) {
        logSubscriptions[idx].stop();
        logSubscriptions.splice(idx, 1);
      }
    });

    socket.on('disconnect', () => {
      console.log(`[ws] Client disconnected: ${socket.id}`);
      removeAllDashboardSubscriptions(socket.id);
      const toRemove = logSubscriptions.filter(s => s.socketId === socket.id);
      for (const sub of toRemove) {
        sub.stop();
      }
      for (let i = logSubscriptions.length - 1; i >= 0; i--) {
        if (logSubscriptions[i].socketId === socket.id) {
          logSubscriptions.splice(i, 1);
        }
      }
    });

    // Dispatcher events — client subscribes to get realtime dispatcher updates
    socket.on('dispatcher:subscribe', async () => {
      try {
        socket.join('dispatcher');
        // Send current status immediately
        const { getDispatcherStatus, getRecentDispatcherEvents: getDispEvents } = await import('../services/dispatcher/dispatcher-service');
        socket.emit('dispatcher:status', getDispatcherStatus());
        socket.emit('dispatcher:events', getDispEvents({ limit: 50 }));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        socket.emit('dispatcher:error', { message });
      }
    });

    socket.on('dispatcher:unsubscribe', () => {
      socket.leave('dispatcher');
    });
  });

  // Subscribe to dispatcher lifecycle events and broadcast to dispatcher room only
  subscribeDispatcher((event: unknown) => {
    const e = event as { type: string; data: unknown };
    const dispatcherRoom = ioServer?.to('dispatcher');
    if (!dispatcherRoom) return;

    if (e.type === 'dispatcher:status') {
      dispatcherRoom.emit('dispatcher:status', e.data);
    } else if (e.type === 'dispatcher:event') {
      dispatcherRoom.emit('dispatcher:event', e.data);
    } else if (e.type === 'dispatcher:queue') {
      dispatcherRoom.emit('dispatcher:queue', e.data);
    } else if (e.type === 'dispatcher:error') {
      dispatcherRoom.emit('dispatcher:error', e.data);
    } else if (e.type === 'dispatcher:cycle-start') {
      dispatcherRoom.emit('dispatcher:cycle-start', e.data);
    } else if (e.type === 'dispatcher:cycle-end') {
      dispatcherRoom.emit('dispatcher:cycle-end', e.data);
    }
  });

  // Set broadcast callback for dispatcher events emitted via emitDispatcherEvent
  setBroadcastCallback((event) => {
    ioServer?.to('dispatcher').emit('dispatcher:event', event);
  });

  return io;
}
