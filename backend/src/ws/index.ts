import fs from 'fs';
import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import { tailLogFile, parseLogLine, resolveLogPath } from '../services/log-stream-service';
import { getAllWorkers } from '../services/worker-service';
import { checkDispatcherRunning } from '../services/heartbeat-service';
import { getIssuesByState } from '../services/issue-service';
import { getRecentEvents } from '../services/issue-log-service';

interface LogSubscription {
  socketId: string;
  workerId: string;
  stop: () => void;
}

const logSubscriptions: LogSubscription[] = [];

export function setupWebSocket(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: { origin: true },
    serveClient: false,
  });

  io.on('connection', (socket: Socket) => {
    console.log(`[ws] Client connected: ${socket.id}`);

    socket.on('dashboard:subscribe', async (data: { projectId: string }) => {
      socket.join(`dashboard:${data.projectId}`);

      const [states, events, workers] = await Promise.all([
        getIssuesByState(data.projectId),
        getRecentEvents(data.projectId, 20),
        getAllWorkers(),
      ]);

      socket.emit('dashboard:update', {
        states,
        workers,
        dispatcherRunning: checkDispatcherRunning(),
      });

      socket.emit('dashboard:events', { events });
    });

    socket.on('dashboard:unsubscribe', (data: { projectId: string }) => {
      socket.leave(`dashboard:${data.projectId}`);
    });

    socket.on('logs:subscribe', (data: { workerId: string }) => {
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
      const content = fs.readFileSync(logPath, 'utf-8');
      const lines = content.split('\n').filter((l: string) => l.trim()).slice(-100);
      for (const line of lines) {
        socket.emit('log:line', parseLogLine(line, workerId));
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
  });

  return io;
}
