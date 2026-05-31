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

async function readRegistry(): Promise<Registry> {
  try {
    if (!fs.existsSync(PATHS.managerWorkersFile)) {
      return {};
    }
    const raw = await fs.promises.readFile(PATHS.managerWorkersFile, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function writeRegistry(registry: Registry): Promise<void> {
  const dir = path.dirname(PATHS.managerWorkersFile);
  if (!fs.existsSync(dir)) {
    await fs.promises.mkdir(dir, { recursive: true });
  }
  await fs.promises.writeFile(PATHS.managerWorkersFile, JSON.stringify(registry, null, 2), 'utf-8');
}

export async function addWorker(workerId: string, entry: RegistryEntry): Promise<void> {
  const registry = await readRegistry();
  registry[workerId] = entry;
  await writeRegistry(registry);
}

export async function removeWorker(workerId: string): Promise<boolean> {
  const registry = await readRegistry();
  if (registry[workerId]) {
    delete registry[workerId];
    await writeRegistry(registry);
    return true;
  }
  return false;
}

/** Remove dead workers from the registry and write back. */
export async function cleanupDeadWorkers(): Promise<void> {
  const registry = await readRegistry();
  let changed = false;
  for (const [id, entry] of Object.entries(registry)) {
    if (!isProcessAlive(entry.pid)) {
      delete registry[id];
      changed = true;
    }
  }
  if (changed) {
    await writeRegistry(registry);
  }
}

/** Read the managed workers registry without side effects. */
export async function getManagedWorkers(): Promise<Registry> {
  return readRegistry();
}

export async function getNextWorkerIndex(role: 'B' | 'C'): Promise<string> {
  const registry = await readRegistry();
  const existing = Object.entries(registry)
    .filter(([, e]) => e.role === role)
    .map(([id]) => parseInt(id.split('-')[1], 10))
    .filter(n => !isNaN(n));

  const maxIndex = existing.length > 0 ? Math.max(...existing) : 0;
  return String(maxIndex + 1).padStart(2, '0');
}
