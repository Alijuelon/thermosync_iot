import type {
  ACMode,
  ESP32Node,
  FanSpeed,
  FullStateIRPayload,
  LearnedIrCode,
  PzemTelemetry,
  TelemetryHistoryRecord,
  TelemetryPoint,
} from '@/lib/iot-engine';
import type { FirmwareCommandAction } from '@/lib/supabase-iot-repo';

export interface DirectEspCommandItem {
  id: string;
  nodeId: string;
  command: FirmwareCommandAction;
  payload: Partial<FullStateIRPayload> & { raw_data?: string };
  createdAt: string;
  dispatchedAt?: number;
}

export interface LiveEspNodeSnapshot {
  nodeId: string;
  name?: string;
  deviceToken?: string;
  firmwareVersion?: string;
  ipAddress?: string;
  wifiSsid?: string;
  rssi?: number | null;
  lastSeen: string;
  temperature: number | null;
  humidity: number | null;
  pzem?: PzemTelemetry;
  liveAcState?: {
    power: boolean;
    temp: number;
    mode: ACMode;
    fan: FanSpeed;
    protocol: string;
    updatedAt: string;
  };
  telemetryHistory: TelemetryPoint[];
  recentLogs: TelemetryHistoryRecord[];
  lastSupabaseNodeSyncMs?: number;
}

const globalForEspStore = globalThis as unknown as {
  __thermosyncEspQueue?: Map<string, DirectEspCommandItem[]>;
  __thermosyncExecutedIds?: Map<string, number>;
  __thermosyncLiveNodes?: Map<string, LiveEspNodeSnapshot>;
  __thermosyncLiveLearnedIr?: Map<string, LearnedIrCode[]>;
};

function getQueueMap(): Map<string, DirectEspCommandItem[]> {
  if (!globalForEspStore.__thermosyncEspQueue) {
    globalForEspStore.__thermosyncEspQueue = new Map<
      string,
      DirectEspCommandItem[]
    >();
  }
  return globalForEspStore.__thermosyncEspQueue;
}

function getExecutedMap(): Map<string, number> {
  if (!globalForEspStore.__thermosyncExecutedIds) {
    globalForEspStore.__thermosyncExecutedIds = new Map<string, number>();
  }
  return globalForEspStore.__thermosyncExecutedIds;
}

function getLiveNodesMap(): Map<string, LiveEspNodeSnapshot> {
  if (!globalForEspStore.__thermosyncLiveNodes) {
    globalForEspStore.__thermosyncLiveNodes = new Map<
      string,
      LiveEspNodeSnapshot
    >();
  }
  return globalForEspStore.__thermosyncLiveNodes;
}

function getLiveLearnedIrMap(): Map<string, LearnedIrCode[]> {
  if (!globalForEspStore.__thermosyncLiveLearnedIr) {
    globalForEspStore.__thermosyncLiveLearnedIr = new Map<
      string,
      LearnedIrCode[]
    >();
  }
  return globalForEspStore.__thermosyncLiveLearnedIr;
}

function formatWibHHMM(isoString: string): string {
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return '--:--';
  const wib = new Date(ts + 7 * 3600 * 1000);
  const hh = String(wib.getUTCHours()).padStart(2, '0');
  const mm = String(wib.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function enqueueDirectEspCommand(item: DirectEspCommandItem): void {
  const map = getQueueMap();
  const key = item.nodeId.trim();
  const list = map.get(key) || [];
  if (!list.some((existing) => existing.id === item.id)) {
    list.push(item);
  }
  if (list.length > 25) {
    list.splice(0, list.length - 25);
  }
  map.set(key, list);
}

/**
 * Returns pending commands not yet dispatched to the ESP8266 in the last 8 seconds,
 * marking them with `dispatchedAt` while waiting for the real ACK from ESP8266.
 */
export function takePendingDirectEspCommands(
  nodeId: string
): DirectEspCommandItem[] {
  const map = getQueueMap();
  const key = nodeId.trim();
  const list = map.get(key) || [];
  if (list.length === 0) return [];

  const now = Date.now();
  const executedMap = getExecutedMap();

  // Prune commands already acknowledged or older than 2 minutes
  const active = list.filter(
    (item) =>
      !executedMap.has(item.id) &&
      now - Date.parse(item.createdAt || new Date().toISOString()) < 120000
  );
  map.set(key, active);

  // Deliver commands that haven't been dispatched yet (or retry once if >= 6s passed without ACK)
  const toDeliver = active.filter(
    (item) => !item.dispatchedAt || now - item.dispatchedAt >= 6000
  );
  for (const item of toDeliver) {
    item.dispatchedAt = now;
  }
  return toDeliver;
}

export function drainDirectEspCommands(nodeId: string): DirectEspCommandItem[] {
  return takePendingDirectEspCommands(nodeId);
}

export function acknowledgeDirectEspCommand(
  commandId: string,
  nodeId?: string
): void {
  if (!commandId) return;
  const executedMap = getExecutedMap();
  executedMap.set(commandId, Date.now());

  // Prune old executed entries (> 500)
  if (executedMap.size > 500) {
    const oldestKey = executedMap.keys().next().value;
    if (oldestKey) executedMap.delete(oldestKey);
  }

  const queueMap = getQueueMap();
  if (nodeId) {
    const key = nodeId.trim();
    const list = queueMap.get(key) || [];
    queueMap.set(
      key,
      list.filter((c) => c.id !== commandId)
    );
  } else {
    for (const [k, list] of queueMap.entries()) {
      queueMap.set(
        k,
        list.filter((c) => c.id !== commandId)
      );
    }
  }
}

export function isDirectEspCommandExecuted(commandId: string): boolean {
  return getExecutedMap().has(commandId);
}

export function touchLiveEspPresence(params: {
  nodeId: string;
  name?: string;
  deviceToken?: string;
  firmwareVersion?: string;
  ipAddress?: string;
  wifiSsid?: string;
  rssi?: number | null;
}): LiveEspNodeSnapshot {
  const map = getLiveNodesMap();
  const key = params.nodeId.trim();
  const nowIso = new Date().toISOString();
  const prev = map.get(key);

  const next: LiveEspNodeSnapshot = {
    nodeId: key,
    name: params.name || prev?.name,
    deviceToken: params.deviceToken || prev?.deviceToken,
    firmwareVersion: params.firmwareVersion || prev?.firmwareVersion,
    ipAddress: params.ipAddress || prev?.ipAddress,
    wifiSsid: params.wifiSsid || prev?.wifiSsid,
    rssi: typeof params.rssi === 'number' ? params.rssi : prev?.rssi,
    lastSeen: nowIso,
    temperature: prev?.temperature ?? null,
    humidity: prev?.humidity ?? null,
    pzem: prev?.pzem,
    liveAcState: prev?.liveAcState,
    telemetryHistory: prev?.telemetryHistory || [],
    recentLogs: prev?.recentLogs || [],
    lastSupabaseNodeSyncMs: prev?.lastSupabaseNodeSyncMs,
  };

  map.set(key, next);
  return next;
}

export function recordLiveEspTelemetry(params: {
  nodeId: string;
  name?: string;
  firmwareVersion?: string;
  ipAddress?: string;
  wifiSsid?: string;
  rssi?: number | null;
  temperature?: number | null;
  humidity?: number | null;
  voltage?: number | null;
  current?: number | null;
  power?: number | null;
  energy?: number | null;
  frequency?: number | null;
  powerFactor?: number | null;
  acPower?: boolean | null;
  acTemp?: number | null;
  acMode?: string | null;
  acFan?: string | null;
  acProtocol?: string | null;
}): LiveEspNodeSnapshot {
  const map = getLiveNodesMap();
  const key = params.nodeId.trim();
  const nowIso = new Date().toISOString();
  const prev = map.get(key);

  const validTemp =
    typeof params.temperature === 'number' &&
    Number.isFinite(params.temperature) &&
    params.temperature > 0
      ? Number(params.temperature.toFixed(1))
      : null;
  const validHum =
    typeof params.humidity === 'number' &&
    Number.isFinite(params.humidity) &&
    params.humidity > 0
      ? Math.round(params.humidity)
      : null;

  const validVoltage =
    typeof params.voltage === 'number' &&
    Number.isFinite(params.voltage) &&
    params.voltage > 0
      ? Number(params.voltage.toFixed(1))
      : null;

  const hasPzem = validVoltage !== null;
  const pzem: PzemTelemetry | undefined = hasPzem
    ? {
        voltage: validVoltage,
        current:
          typeof params.current === 'number' && Number.isFinite(params.current)
            ? Number(params.current.toFixed(3))
            : null,
        power:
          typeof params.power === 'number' && Number.isFinite(params.power)
            ? Number(params.power.toFixed(1))
            : null,
        energy:
          typeof params.energy === 'number' && Number.isFinite(params.energy)
            ? Number(params.energy.toFixed(3))
            : null,
        frequency:
          typeof params.frequency === 'number' &&
          Number.isFinite(params.frequency)
            ? Number(params.frequency.toFixed(1))
            : null,
        pf:
          typeof params.powerFactor === 'number' &&
          Number.isFinite(params.powerFactor)
            ? Number(params.powerFactor.toFixed(2))
            : null,
      }
    : undefined;

  const prevHistory = prev?.telemetryHistory || [];
  const nextHistory: TelemetryPoint[] =
    validTemp !== null
      ? [
          ...prevHistory.slice(-15),
          {
            time: formatWibHHMM(nowIso),
            temp: validTemp,
            humidity: validHum ?? 0,
          },
        ]
      : prevHistory;

  const normalizedMode: ACMode =
    params.acMode === 'cool' ||
    params.acMode === 'dry' ||
    params.acMode === 'fan' ||
    params.acMode === 'auto'
      ? params.acMode
      : 'cool';

  const normalizedFan: FanSpeed =
    params.acFan === 'low' ||
    params.acFan === 'med' ||
    params.acFan === 'high' ||
    params.acFan === 'auto'
      ? params.acFan
      : params.acFan === 'medium'
      ? 'med'
      : 'auto';

  const logRecord: TelemetryHistoryRecord = {
    id: `live-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    nodeId: key,
    temperature: validTemp,
    humidity: validHum,
    voltage: pzem?.voltage ?? null,
    current: pzem?.current ?? null,
    power: pzem?.power ?? null,
    energy: pzem?.energy ?? null,
    frequency: pzem?.frequency ?? null,
    pf: pzem?.pf ?? null,
    rssi: typeof params.rssi === 'number' ? params.rssi : prev?.rssi ?? null,
    acPower: typeof params.acPower === 'boolean' ? params.acPower : null,
    acTemp: typeof params.acTemp === 'number' ? params.acTemp : null,
    acMode: params.acMode || null,
    acProtocol: params.acProtocol || null,
    createdAt: nowIso,
  };

  const next: LiveEspNodeSnapshot = {
    nodeId: key,
    name: params.name || prev?.name,
    deviceToken: prev?.deviceToken,
    firmwareVersion: params.firmwareVersion || prev?.firmwareVersion,
    ipAddress: params.ipAddress || prev?.ipAddress,
    wifiSsid: params.wifiSsid || prev?.wifiSsid,
    rssi: typeof params.rssi === 'number' ? params.rssi : prev?.rssi,
    lastSeen: nowIso,
    temperature: validTemp,
    humidity: validHum,
    pzem,
    liveAcState:
      typeof params.acPower === 'boolean' || params.acProtocol
        ? {
            power: Boolean(params.acPower),
            temp: typeof params.acTemp === 'number' ? params.acTemp : 24,
            mode: normalizedMode,
            fan: normalizedFan,
            protocol: params.acProtocol || 'COOLIX',
            updatedAt: nowIso,
          }
        : prev?.liveAcState,
    telemetryHistory: nextHistory,
    recentLogs: [logRecord, ...(prev?.recentLogs || [])].slice(0, 30),
    lastSupabaseNodeSyncMs: prev?.lastSupabaseNodeSyncMs,
  };

  map.set(key, next);
  return next;
}

export function markSupabaseNodeSynced(nodeId: string): void {
  const snap = getLiveNodesMap().get(nodeId.trim());
  if (snap) {
    snap.lastSupabaseNodeSyncMs = Date.now();
  }
}

export function shouldThrottleSupabaseNodeSync(
  nodeId: string,
  intervalMs = 15000
): boolean {
  const snap = getLiveNodesMap().get(nodeId.trim());
  if (!snap?.lastSupabaseNodeSyncMs) return false;
  return Date.now() - snap.lastSupabaseNodeSyncMs < intervalMs;
}

export function getAllLiveEspNodeSnapshots(): LiveEspNodeSnapshot[] {
  return Array.from(getLiveNodesMap().values());
}

export function mergeLiveMemoryNodes(
  baseNodes: ESP32Node[]
): ESP32Node[] {
  const snapshots = getAllLiveEspNodeSnapshots();
  if (snapshots.length === 0) return baseNodes;

  const byId = new Map<string, ESP32Node>(
    baseNodes.map((n) => [n.id, n])
  );

  for (const snap of snapshots) {
    const existing = byId.get(snap.nodeId);
    const snapTs = Date.parse(snap.lastSeen) || 0;
    const existingTs = existing ? Date.parse(existing.lastSeen) || 0 : 0;

    if (existing) {
      if (snapTs >= existingTs) {
        byId.set(snap.nodeId, {
          ...existing,
          name: snap.name || existing.name,
          firmwareVersion: snap.firmwareVersion || existing.firmwareVersion,
          ipAddress: snap.ipAddress || existing.ipAddress,
          wifiSsid: snap.wifiSsid || existing.wifiSsid,
          rssi:
            typeof snap.rssi === 'number' ? snap.rssi : existing.rssi,
          lastSeen: snap.lastSeen,
          temperature:
            snap.temperature !== null ? snap.temperature : existing.temperature,
          humidity:
            snap.humidity !== null ? snap.humidity : existing.humidity,
          pzem: snap.pzem ?? existing.pzem,
          liveAcState: snap.liveAcState ?? existing.liveAcState,
          telemetryHistory:
            snap.telemetryHistory.length > 0
              ? snap.telemetryHistory
              : existing.telemetryHistory,
        });
      }
    } else {
      byId.set(snap.nodeId, {
        id: snap.nodeId,
        userId: 'user-demo-1',
        name: snap.name || 'ESP8266 Utama (Smart AC Controller)',
        roomLabel: 'Ruangan Utama',
        macAddress: '',
        ipAddress: snap.ipAddress || '',
        wifiSsid: snap.wifiSsid,
        rssi: snap.rssi ?? null,
        firmwareVersion:
          snap.firmwareVersion || 'v4.0.0-esp8266-nextjs-direct',
        deviceToken: snap.deviceToken || 'ts_live_esp8266_utama',
        tokenHash: snap.deviceToken || 'ts_live_esp8266_utama',
        lastSeen: snap.lastSeen,
        temperature: snap.temperature ?? 0,
        humidity: snap.humidity ?? 0,
        pzem: snap.pzem,
        liveAcState: snap.liveAcState,
        telemetryHistory: snap.telemetryHistory,
        pinout: {
          dht22: 'GPIO 21',
          irRx: 'GPIO 18',
          irTx: 'Multi-Channel 1–4',
        },
      });
    }
  }

  return Array.from(byId.values());
}

export function recordLiveLearnedIr(params: {
  nodeId: string;
  protocol: string;
  rawHex: string;
  bits: number;
  rawData?: string;
}): { code: LearnedIrCode; duplicate: boolean } {
  const map = getLiveLearnedIrMap();
  const key = params.nodeId.trim();
  const list = map.get(key) || [];
  const normProto = params.protocol.trim().toUpperCase();
  const normHex = params.rawHex.trim().toUpperCase();

  const existing = list.find(
    (c) =>
      c.protocol.toUpperCase() === normProto &&
      c.rawHex.toUpperCase() === normHex &&
      c.bits === params.bits
  );
  if (existing) {
    return { code: existing, duplicate: true };
  }

  const created: LearnedIrCode = {
    id: `live-ir-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    nodeId: key,
    protocol: normProto,
    rawHex: params.rawHex,
    bits: params.bits,
    rawData: params.rawData,
    createdAt: new Date().toISOString(),
  };

  map.set(key, [created, ...list].slice(0, 20));
  return { code: created, duplicate: false };
}

export function getAllLiveLearnedIrCodes(): LearnedIrCode[] {
  const all: LearnedIrCode[] = [];
  for (const list of getLiveLearnedIrMap().values()) {
    all.push(...list);
  }
  return all;
}

export function peekDirectEspCommands(nodeId: string): DirectEspCommandItem[] {
  return [...(getQueueMap().get(nodeId.trim()) || [])];
}
