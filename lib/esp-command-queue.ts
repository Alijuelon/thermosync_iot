import type { FullStateIRPayload } from '@/lib/iot-engine';
import type { FirmwareCommandAction } from '@/lib/supabase-iot-repo';

export interface DirectEspCommandItem {
  id: string;
  nodeId: string;
  command: FirmwareCommandAction;
  payload: Partial<FullStateIRPayload> & { raw_data?: string };
  createdAt: string;
}

// Global in-memory queue persisted across hot reloads in Node.js process
const globalForEspQueue = globalThis as unknown as {
  __thermosyncEspQueue?: Map<string, DirectEspCommandItem[]>;
};

function getQueueMap(): Map<string, DirectEspCommandItem[]> {
  if (!globalForEspQueue.__thermosyncEspQueue) {
    globalForEspQueue.__thermosyncEspQueue = new Map<
      string,
      DirectEspCommandItem[]
    >();
  }
  return globalForEspQueue.__thermosyncEspQueue;
}

export function enqueueDirectEspCommand(item: DirectEspCommandItem): void {
  const map = getQueueMap();
  const key = item.nodeId.trim();
  const list = map.get(key) || [];
  // Deduplicate by command id
  if (!list.some((existing) => existing.id === item.id)) {
    list.push(item);
  }
  // Keep latest 25 commands max per node
  if (list.length > 25) {
    list.splice(0, list.length - 25);
  }
  map.set(key, list);
}

export function drainDirectEspCommands(nodeId: string): DirectEspCommandItem[] {
  const map = getQueueMap();
  const key = nodeId.trim();
  const list = map.get(key) || [];
  if (list.length === 0) return [];
  map.set(key, []);
  return list;
}

export function peekDirectEspCommands(nodeId: string): DirectEspCommandItem[] {
  const map = getQueueMap();
  return [...(map.get(nodeId.trim()) || [])];
}
