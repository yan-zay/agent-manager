import fs from 'fs';
import path from 'path';
import { PATHS } from '../utils/paths';
import { isProcessAlive } from '../utils/powershell';

export interface RegistryEntry {
  role: 'B' | 'C';
  index: string;
  pid: number;
  startedAt: string;
  projectId?: string;
  managedBy: 'ai_factory-manager';
}

export interface Registry {
  [workerId: string]: RegistryEntry;
}

function readRegistry(): Registry {
  try {
    if (!fs.existsSync(PATHS.managerWorkersFile)) {
      return {};
    }
    const raw = fs.readFileSync(PATHS.managerWorkersFile, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function writeRegistry(registry: Registry): void {
  const dir = path.dirname(PATHS.managerWorkersFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(PATHS.managerWorkersFile, JSON.stringify(registry, null, 2), 'utf-8');
}

export function addWorker(workerId: string, entry: RegistryEntry): void {
  const registry = readRegistry();
  registry[workerId] = entry;
  writeRegistry(registry);
}

export function removeWorker(workerId: string): boolean {
  const registry = readRegistry();
  if (registry[workerId]) {
    delete registry[workerId];
    writeRegistry(registry);
    return true;
  }
  return false;
}

export function getManagedWorkers(): Registry {
  const registry = readRegistry();
  let changed = false;
  for (const [id, entry] of Object.entries(registry)) {
    if (!isProcessAlive(entry.pid)) {
      delete registry[id];
      changed = true;
    }
  }
  if (changed) {
    writeRegistry(registry);
  }
  return registry;
}

export function getNextWorkerIndex(role: 'B' | 'C'): string {
  const registry = readRegistry();
  const existing = Object.entries(registry)
    .filter(([, e]) => e.role === role)
    .map(([id]) => parseInt(id.split('-')[1], 10))
    .filter(n => !isNaN(n));

  const maxIndex = existing.length > 0 ? Math.max(...existing) : 0;
  return String(maxIndex + 1).padStart(2, '0');
}
