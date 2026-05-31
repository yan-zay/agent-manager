import fs from 'fs';
import path from 'path';
import { PATHS } from '../utils/paths';

export interface LogLine {
  timestamp: string;
  level: 'error' | 'warn' | 'info';
  worker: string;
  raw: string;
}

export interface LogFile {
  name: string;
  path: string;
  size: number;
  modifiedAt: string;
}

export function listLogFiles(): LogFile[] {
  if (!fs.existsSync(PATHS.logsDir)) {
    return [];
  }

  return fs.readdirSync(PATHS.logsDir)
    .filter(f => f.endsWith('.log'))
    .map(f => {
      const stat = fs.statSync(path.join(PATHS.logsDir, f));
      return {
        name: f,
        path: path.join(PATHS.logsDir, f),
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

// Try to extract an ISO timestamp from the beginning of a log line
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?/;

export function parseLogLine(line: string, workerName: string): LogLine {
  let level: LogLine['level'] = 'info';

  const upperLine = line.toUpperCase();
  if (upperLine.includes('FATAL') || upperLine.includes('ERROR')) {
    level = 'error';
  } else if (upperLine.includes('WARN') || upperLine.includes('WARNING')) {
    level = 'warn';
  }

  let timestamp: string;
  const match = line.match(ISO_TIMESTAMP_RE);
  if (match) {
    const parsed = new Date(match[0]);
    timestamp = Number.isNaN(parsed.getTime()) ? match[0] : parsed.toISOString();
  } else {
    timestamp = new Date().toISOString();
  }

  return {
    timestamp,
    level,
    worker: workerName,
    raw: line,
  };
}

export function tailLogFile(
  filePath: string,
  workerName: string,
  onLine: (line: LogLine) => void,
  onError: (err: Error) => void
): () => void {
  if (!fs.existsSync(filePath)) {
    onError(new Error(`Log file not found: ${filePath}`));
    return () => {};
  }

  let position = fs.statSync(filePath).size;

  const watcher = fs.watch(filePath, (eventType) => {
    if (eventType !== 'change') return;

    try {
      const stat = fs.statSync(filePath);
      if (stat.size < position) {
        position = 0;
      }

      if (stat.size > position) {
        const stream = fs.createReadStream(filePath, {
          encoding: 'utf-8',
          start: position,
          end: stat.size,
        });

        let buffer = '';
        stream.on('data', (chunk: string | Buffer) => {
          buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (line.trim()) {
              onLine(parseLogLine(line, workerName));
            }
          }
        });

        stream.on('error', onError);
        stream.on('end', () => {
          position = stat.size;
        });
      }
    } catch (err) {
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  });

  watcher.on('error', onError);

  return () => watcher.close();
}

export function resolveLogPath(workerId: string): string | null {
  if (!fs.existsSync(PATHS.logsDir)) {
    return null;
  }

  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const fileName = `${workerId}-${today}.log`;
  const filePath = path.join(PATHS.logsDir, fileName);

  if (fs.existsSync(filePath)) {
    return filePath;
  }

  const files = fs.readdirSync(PATHS.logsDir)
    .filter(f => f.startsWith(`${workerId}-`) && f.endsWith('.log'))
    .sort()
    .reverse();

  if (files.length > 0) {
    return path.join(PATHS.logsDir, files[0]);
  }

  return null;
}
