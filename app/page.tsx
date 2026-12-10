'use client';

import React, { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  LayoutDashboard,
  Sliders,
  Cpu,
  History,
  Sun,
  Moon,
  Power,
  Thermometer,
  Droplets,
  Radio,
  Globe,
  ArrowUpRight,
  User,
  AlertTriangle,
  CheckCircle2,
  Plus,
  Loader2,
  PowerOff,
  Snowflake,
  Sparkles,
  Wind,
  Shield,
  Zap,
  WifiOff,
  RefreshCw,
  Server,
} from 'lucide-react';
import {
  INITIAL_SEED_TIMESTAMP,
  formatTimeHHMMSS,
  isEsp32Online,
  getOnlineDashboardNodes,
  formatLastSeenLabel,
  buildFullStatePayload,
  formatCommandSummary,
  generateDeviceToken,
  getIrChannelInfo,
  hasMultipleActiveChannels,
  hasPzemReading,
  formatPzemPower,
  evaluateRssiStatus,
  IR_PROTOCOL_CATALOG,
  DYNAMIC_IR_PROTOCOL_OPTIONS,
  getDynamicProtocolOption,
  formatFriendlyDeviceName,
  type ESP32Node,
  type ACAppliance,
  type DeviceCommand,
  type ACState,
  type ACMode,
  type FanSpeed,
  type CommandSource,
  type IrTxPin,
  type LearnedIrCode,
  type TelemetryHistoryRecord,
} from '@/lib/iot-engine';
import { SparklineChart } from '@/components/sparkline-chart';
import { PzemTelemetryPanel } from '@/components/pzem-telemetry-panel';
import { UniversalACController } from '@/components/universal-ac-controller';
import { DevicesManagement } from '@/components/devices-management';
import { HistoryActivityView } from '@/components/history-activity-view';
import {
  AuthModal,
  LoginForm,
  type UserSession,
} from '@/components/auth-modal';
import { getSupabaseClient } from '@/lib/supabase';
import { getIotApiUrl, getApiServerLabel } from '@/lib/api-client';

type NavSection = 'dashboard' | 'controller' | 'devices' | 'history';

// Wait for real ESP8266 hardware execution confirmation (device_commands.status === 'executed')
async function waitForEspCommandExecution(
  commandId: string,
  targetAppliance?: ACAppliance,
  maxWaitMs = 11000
): Promise<{ executed: boolean; latencyMs: number }> {
  const pollIntervalMs = 700;
  const maxAttempts = Math.max(1, Math.ceil(maxWaitMs / pollIntervalMs));

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    try {
      const res = await fetch(getIotApiUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'check_command_status',
          commandId,
          targetAppliance,
        }),
      });
      const json = await res.json();
      if (json?.status === 'executed') {
        return {
          executed: true,
          latencyMs: attempt * pollIntervalMs,
        };
      }
      if (json?.status === 'timeout') {
        return {
          executed: false,
          latencyMs: attempt * pollIntervalMs,
        };
      }
    } catch {
      // Continue polling until timeout
    }
  }

  // Mark timeout in Supabase so stale pending command does not linger
  try {
    await fetch(getIotApiUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'check_command_status',
        commandId,
        markTimeout: true,
      }),
    });
  } catch {
    // Ignore cleanup error
  }

  return {
    executed: false,
    latencyMs: maxWaitMs,
  };
}

const AUTH_STORAGE_KEY = 'thermosync_session_v1';
const AUTH_EVENT_NAME = 'thermosync-auth-change';

interface AuthStoreSnapshot {
  checked: boolean;
  user: UserSession | null;
}

const SERVER_AUTH_SNAPSHOT: AuthStoreSnapshot = { checked: false, user: null };
let cachedRawSession: string | null | undefined = undefined;
let cachedAuthSnapshot: AuthStoreSnapshot = { checked: true, user: null };

function subscribeAuthStore(callback: () => void): () => void {
  window.addEventListener('storage', callback);
  window.addEventListener(AUTH_EVENT_NAME, callback);
  return () => {
    window.removeEventListener('storage', callback);
    window.removeEventListener(AUTH_EVENT_NAME, callback);
  };
}

function getClientAuthSnapshot(): AuthStoreSnapshot {
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (raw === cachedRawSession) {
      return cachedAuthSnapshot;
    }
    cachedRawSession = raw;
    if (!raw) {
      cachedAuthSnapshot = { checked: true, user: null };
      return cachedAuthSnapshot;
    }
    const parsed = JSON.parse(raw) as Partial<UserSession>;
    const hasValidSession =
      typeof parsed?.id === 'string' &&
      parsed.id.trim().length > 0 &&
      typeof parsed?.email === 'string' &&
      parsed.email.trim().length > 0;
    cachedAuthSnapshot = hasValidSession
      ? {
          checked: true,
          user: {
            id: String(parsed.id),
            email: String(parsed.email),
            name: String(
              parsed.name || String(parsed.email).split('@')[0] || 'Pengguna'
            ),
            role: String(parsed.role || 'Pemilik Utama'),
          },
        }
      : { checked: true, user: null };
    return cachedAuthSnapshot;
  } catch {
    return cachedAuthSnapshot;
  }
}

function getServerAuthSnapshot(): AuthStoreSnapshot {
  return SERVER_AUTH_SNAPSHOT;
}

function setStoredAuthSession(user: UserSession | null): void {
  try {
    if (user) {
      window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(user));
    } else {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
    }
  } catch {
    // Ignore storage write error
  }
  window.dispatchEvent(new Event(AUTH_EVENT_NAME));
}

export default function ThermoSyncApp() {
  const [activeNav, setActiveNav] = useState<NavSection>('dashboard');
  const [isDark, setIsDark] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(INITIAL_SEED_TIMESTAMP);

  const [esp32Nodes, setEsp32Nodes] = useState<ESP32Node[]>([]);
  const [appliances, setAppliances] = useState<ACAppliance[]>([]);
  const [commands, setCommands] = useState<DeviceCommand[]>([]);
  const [learnedIrCodes, setLearnedIrCodes] = useState<LearnedIrCode[]>([]);
  const [telemetryHistoryLogs, setTelemetryHistoryLogs] = useState<
    TelemetryHistoryRecord[]
  >([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState<boolean>(false);
  const [isRefreshingSync, setIsRefreshingSync] = useState<boolean>(false);
  const refreshBackendRef = useRef<(() => Promise<void>) | null>(null);

  const [selectedApplianceId, setSelectedApplianceId] = useState<string>('');
  const [isAddRemoteOpen, setIsAddRemoteOpen] = useState<boolean>(false);

  // Bulk "Nyalakan Semua" & "Matikan Semua" staggered queue feedback
  const [confirmBulkOffHubId, setConfirmBulkOffHubId] = useState<string | null>(
    null
  );
  const [bulkQueueStatus, setBulkQueueStatus] = useState<
    Record<string, { step: number; total: number }>
  >({});
  const [resettingEnergyNodeId, setResettingEnergyNodeId] = useState<string | null>(
    null
  );
  const [dashboardProtoDrafts, setDashboardProtoDrafts] = useState<
    Record<string, string>
  >({});
  const [applyingProtoAppId, setApplyingProtoAppId] = useState<string | null>(
    null
  );
  const [pendingApplianceActions, setPendingApplianceActions] = useState<
    Record<string, string>
  >({});

  const [syncState, setSyncState] = useState<{
    status: 'idle' | 'sending' | 'confirmed' | 'remote_synced' | 'timeout_error';
    message: string;
    latencyMs?: number;
  }>({
    status: 'idle',
    message: 'Siap',
  });

  const [toastBanner, setToastBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  const authSnapshot = useSyncExternalStore(
    subscribeAuthStore,
    getClientAuthSnapshot,
    getServerAuthSnapshot
  );
  const authChecked = authSnapshot.checked;
  const currentUser = authSnapshot.user;
  const isLoadingData = Boolean(currentUser) && !hasLoadedOnce;

  const [isAuthModalOpen, setIsAuthModalOpen] = useState<boolean>(false);
  const [apiServerStatus, setApiServerStatus] = useState<
    'checking' | 'running' | 'offline'
  >('checking');
  const [apiServerLatencyMs, setApiServerLatencyMs] = useState<number | null>(
    null
  );
  const apiServerLabel = getApiServerLabel();

  // RLS Data Isolation: Only display Hubs, ACs, and Command History owned by currentUser
  const activeUserId = currentUser?.id || '';
  const userEsp32Nodes = currentUser
    ? esp32Nodes.filter(
        (n) =>
          !n.userId ||
          n.userId === activeUserId ||
          n.userId === 'user-demo-1'
      )
    : [];
  const userHubIds = new Set(userEsp32Nodes.map((n) => n.id));
  const userAppliances = currentUser
    ? appliances.filter((a) => userHubIds.has(a.esp32Id))
    : [];
  const userCommands = currentUser
    ? commands.filter((c) => userHubIds.has(c.esp32Id))
    : [];

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [isDark]);

  // Hydrate live actual data from Supabase via API and monitor Server API health
  useEffect(() => {
    if (!currentUser) {
      return;
    }

    let isCancelled = false;
    let realtimeCleanup: (() => void) | null = null;

    const loadFromBackend = async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);
      const startedAt = performance.now();
      try {
        const res = await fetch(getIotApiUrl(), {
          cache: 'no-store',
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        if (!res.ok) {
          if (!isCancelled) {
            setApiServerStatus('offline');
            setApiServerLatencyMs(null);
          }
          return;
        }
        const data = await res.json();
        if (!isCancelled) {
          setApiServerStatus('running');
          setApiServerLatencyMs(Math.max(1, Math.round(performance.now() - startedAt)));
        }
        if (isCancelled || data?.source !== 'supabase') return;

        if (Array.isArray(data.esp32Nodes)) {
          setEsp32Nodes(data.esp32Nodes);
        }
        if (Array.isArray(data.appliances)) {
          setAppliances(data.appliances);
          setSelectedApplianceId((prev) =>
            data.appliances.some((a: ACAppliance) => a.id === prev)
              ? prev
              : data.appliances[0]?.id || ''
          );
        }
        if (Array.isArray(data.commands)) {
          setCommands(data.commands);
        }
        if (Array.isArray(data.learnedIrCodes)) {
          setLearnedIrCodes(data.learnedIrCodes);
        }
        if (Array.isArray(data.telemetryHistoryLogs)) {
          setTelemetryHistoryLogs(data.telemetryHistoryLogs);
        }
        setNowMs(Date.now());

        if (!realtimeCleanup) {
          const supabase = getSupabaseClient();
          const channel = supabase
            .channel('thermosync-realtime-sync')
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'esp32_nodes' },
              () => {
                void loadFromBackend();
              }
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'device_nodes' },
              () => {
                void loadFromBackend();
              }
            )
            .on(
              'postgres_changes',
              { event: 'INSERT', schema: 'public', table: 'telemetry_logs' },
              () => {
                void loadFromBackend();
              }
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'ac_appliances' },
              () => {
                void loadFromBackend();
              }
            )
            .on(
              'postgres_changes',
              { event: '*', schema: 'public', table: 'device_commands' },
              () => {
                void loadFromBackend();
              }
            )
            .on(
              'postgres_changes',
              { event: 'INSERT', schema: 'public', table: 'ir_learned_codes' },
              () => {
                void loadFromBackend();
              }
            )
            .subscribe();

          realtimeCleanup = () => {
            void supabase.removeChannel(channel);
          };
        }
      } catch {
        clearTimeout(timeoutId);
        if (!isCancelled) {
          setApiServerStatus('offline');
          setApiServerLatencyMs(null);
        }
      } finally {
        if (!isCancelled) {
          setHasLoadedOnce(true);
        }
      }
    };

    refreshBackendRef.current = loadFromBackend;
    void loadFromBackend();

    // Sync live ESP8266 heartbeat, telemetry, and AC state every 3s for real-time updates
    const syncPollTimer = setInterval(() => {
      if (!isCancelled) void loadFromBackend();
    }, 3000);

    // Tick local clock every 5s so offline detection (>90s without heartbeat) updates promptly
    const tickTimer = setInterval(() => {
      if (!isCancelled) setNowMs(Date.now());
    }, 5000);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' && !isCancelled) {
        void loadFromBackend();
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      isCancelled = true;
      refreshBackendRef.current = null;
      clearInterval(syncPollTimer);
      clearInterval(tickTimer);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      if (realtimeCleanup) realtimeCleanup();
    };
  }, [currentUser]);

  const persistIotMutation = (payload: Record<string, unknown>) => {
    void fetch(getIotApiUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {
      // Non-blocking fallback when offline
    });
  };

  const showToast = (
    type: 'success' | 'warning' | 'error',
    text: string
  ) => {
    setToastBanner({ type, text });
    setTimeout(() => {
      setToastBanner((prev) => (prev?.text === text ? null : prev));
    }, 4000);
  };

  const handleDispatchStateChange = async (
    applianceId: string,
    nextPartial: Partial<ACState>,
    source: CommandSource = 'Web',
    options?: { simulateTimeout?: boolean }
  ) => {
    const targetApp = appliances.find((a) => a.id === applianceId);
    if (!targetApp) return;

    const parentNode = esp32Nodes.find((n) => n.id === targetApp.esp32Id);
    if (!parentNode || !isEsp32Online(parentNode.lastSeen, nowMs)) {
      showToast(
        'error',
        `${formatFriendlyDeviceName(parentNode?.name)} sedang terputus.`
      );
      return;
    }

    const fullPayload = buildFullStatePayload(targetApp, nextPartial);
    const targetState: ACState = {
      power: fullPayload.power,
      temp: fullPayload.temp,
      mode: fullPayload.mode,
      fan: fullPayload.fan,
      swing: fullPayload.swing,
    };

    const loadingLabel =
      typeof nextPartial.power === 'boolean'
        ? nextPartial.power
          ? 'Menyalakan AC...'
          : 'Mematikan AC...'
        : typeof nextPartial.temp === 'number'
        ? `Mengatur ${nextPartial.temp}°C...`
        : nextPartial.mode
        ? `Mode ${nextPartial.mode.toUpperCase()}...`
        : nextPartial.fan
        ? `Fan ${nextPartial.fan.toUpperCase()}...`
        : typeof nextPartial.swing === 'boolean'
        ? `Swing ${nextPartial.swing ? 'ON' : 'OFF'}...`
        : 'Menunggu ESP...';

    const currentTs = nowMs + 1000;
    setNowMs(currentTs);
    const pendingCmdId = `cmd-${currentTs}-${applianceId}`;
    const nowIso = new Date(currentTs).toISOString();
    const chBadge = getIrChannelInfo(targetApp.irTxPin).shortBadge;

    // Do NOT update appliances state yet! Wait for real ESP8266 confirmation first.
    setPendingApplianceActions((prev) => ({
      ...prev,
      [applianceId]: loadingLabel,
    }));

    const pendingCommand: DeviceCommand = {
      id: pendingCmdId,
      esp32Id: parentNode.id,
      esp32Name: parentNode.name,
      applianceId: targetApp.id,
      applianceName: targetApp.name,
      source,
      actionSummary:
        source === 'Remote Fisik'
          ? `Remote: ${formatCommandSummary(targetState)}`
          : `[${chBadge}] ${formatCommandSummary(targetState)}`,
      payload: fullPayload,
      status: 'pending',
      createdAt: nowIso,
    };

    setCommands((prev) => [pendingCommand, ...prev]);
    setSyncState({
      status: 'sending',
      message: `${loadingLabel} (Menunggu respon ESP8266)`,
    });

    if (options?.simulateTimeout) {
      setTimeout(() => {
        setPendingApplianceActions((prev) => {
          const next = { ...prev };
          delete next[applianceId];
          return next;
        });
        setCommands((prev) =>
          prev.map((c) =>
            c.id === pendingCmdId ? { ...c, status: 'timeout' } : c
          )
        );
        setSyncState({
          status: 'timeout_error',
          message: 'Timeout · ESP8266 Tidak Merespons',
        });
        showToast(
          'warning',
          'ESP8266 tidak merespons perintah. Tampilan tidak diubah.'
        );
      }, 600);
      return;
    }

    try {
      const res = await fetch(getIotApiUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'queue_command',
          applianceId,
          applianceSnapshot: targetApp,
          nodeSnapshot: parentNode,
          nextState: nextPartial,
          source,
        }),
      });
      const json = await res.json();
      if (json?.ok && json.command) {
        const realCmdId = json.command.id as string;
        setCommands((prev) =>
          prev.map((c) => (c.id === pendingCmdId ? json.command : c))
        );

        const execResult = await waitForEspCommandExecution(
          realCmdId,
          json.appliance
        );

        if (execResult.executed) {
          const confirmedIso = new Date().toISOString();
          setAppliances((prev) =>
            prev.map((app) =>
              app.id === applianceId
                ? {
                    ...(json.appliance || app),
                    state: targetState,
                    lastUpdated: confirmedIso,
                    lastSource: source,
                  }
                : app
            )
          );
          setCommands((prev) =>
            prev.map((c) =>
              c.id === realCmdId ? { ...c, status: 'executed' } : c
            )
          );
          setSyncState({
            status: source === 'Remote Fisik' ? 'remote_synced' : 'confirmed',
            message:
              source === 'Remote Fisik'
                ? 'Sinkronisasi Remote'
                : 'Dieksekusi oleh ESP8266',
            latencyMs: execResult.latencyMs,
          });
          showToast(
            'success',
            `ESP8266 merespons: ${formatCommandSummary(targetState)} (${execResult.latencyMs}ms)`
          );
          if (refreshBackendRef.current) void refreshBackendRef.current();
        } else {
          setCommands((prev) =>
            prev.map((c) =>
              c.id === realCmdId ? { ...c, status: 'timeout' } : c
            )
          );
          setSyncState({
            status: 'timeout_error',
            message: 'ESP8266 tidak merespons · Status tetap',
          });
          showToast(
            'error',
            'ESP8266 tidak merespons perintah dalam batas waktu. Status AC tidak diubah.'
          );
        }
      } else {
        setCommands((prev) =>
          prev.map((c) =>
            c.id === pendingCmdId ? { ...c, status: 'timeout' } : c
          )
        );
        setSyncState({
          status: 'timeout_error',
          message: 'Gagal mengirim perintah',
        });
        showToast(
          'error',
          json?.error || 'Gagal mengirim perintah ke Supabase.'
        );
      }
    } catch {
      setCommands((prev) =>
        prev.map((c) =>
          c.id === pendingCmdId ? { ...c, status: 'timeout' } : c
        )
      );
      setSyncState({
        status: 'timeout_error',
        message: 'Koneksi gagal',
      });
      showToast('error', 'Koneksi gagal saat mengirim perintah AC.');
    } finally {
      setPendingApplianceActions((prev) => {
        const next = { ...prev };
        delete next[applianceId];
        return next;
      });
    }
  };

  // Sequential Bulk Power Control (ON or OFF) with Real ESP8266 Confirmation
  const handleBulkPowerHub = async (esp32Id: string, targetPower: boolean) => {
    const hub = esp32Nodes.find((n) => n.id === esp32Id);
    if (!hub || !isEsp32Online(hub.lastSeen, nowMs)) return;

    const targetAppliances = appliances.filter(
      (a) => a.esp32Id === esp32Id && a.state.power !== targetPower
    );
    setConfirmBulkOffHubId(null);

    if (targetAppliances.length === 0) {
      showToast(
        'warning',
        `Semua AC di ${hub.name} sudah ${targetPower ? 'ON' : 'OFF'}.`
      );
      return;
    }

    const initialQueue: Record<string, { step: number; total: number }> = {};
    targetAppliances.forEach((ac, idx) => {
      initialQueue[ac.id] = {
        step: idx + 1,
        total: targetAppliances.length,
      };
    });
    setBulkQueueStatus((prev) => ({ ...prev, ...initialQueue }));

    for (const ac of targetAppliances) {
      await handleDispatchStateChange(ac.id, { power: targetPower }, 'Web');
      setBulkQueueStatus((prev) => {
        const next = { ...prev };
        delete next[ac.id];
        return next;
      });
    }
  };

  const handleRefreshLiveSync = async () => {
    if (!refreshBackendRef.current) return;
    setIsRefreshingSync(true);
    try {
      await refreshBackendRef.current();
    } finally {
      setIsRefreshingSync(false);
    }
  };

  const handleResetEnergyNode = async (node: ESP32Node) => {
    setResettingEnergyNodeId(node.id);
    try {
      const res = await fetch(getIotApiUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'hardware_command',
          esp32Id: node.id,
          esp32Name: node.name,
          firmwareCommand: 'reset_energy',
        }),
      });
      const json = await res.json();
      if (json?.ok && json.command) {
        setCommands((prev) => [json.command, ...prev]);
        const execResult = await waitForEspCommandExecution(json.command.id);
        if (execResult.executed) {
          setCommands((prev) =>
            prev.map((c) =>
              c.id === json.command.id ? { ...c, status: 'executed' } : c
            )
          );
          showToast(
            'success',
            `ESP8266 merespons: Pemakaian listrik (kWh) pada ${formatFriendlyDeviceName(node.name)} berhasil di-reset.`
          );
          if (refreshBackendRef.current) void refreshBackendRef.current();
        } else {
          setCommands((prev) =>
            prev.map((c) =>
              c.id === json.command.id ? { ...c, status: 'timeout' } : c
            )
          );
          showToast(
            'error',
            'ESP8266 tidak merespons perintah Reset kWh.'
          );
        }
      } else {
        showToast(
          'error',
          json?.error || 'Gagal mengirim perintah Reset kWh.'
        );
      }
    } catch {
      showToast('error', 'Koneksi terputus saat mengirim Reset kWh.');
    } finally {
      setResettingEnergyNodeId(null);
    }
  };

  const handleTriggerLearnIr = async (
    esp32Id: string
  ): Promise<{ ok: boolean; error?: string }> => {
    const node = esp32Nodes.find((n) => n.id === esp32Id);
    if (!node || !isEsp32Online(node.lastSeen, nowMs)) {
      const msg =
        'Perangkat ESP8266 sedang Offline. Tidak dapat memulai scan remote.';
      showToast('error', msg);
      return { ok: false, error: msg };
    }
    try {
      const res = await fetch(getIotApiUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'hardware_command',
          esp32Id,
          esp32Name: node?.name || esp32Id,
          firmwareCommand: 'learn_ir',
        }),
      });
      const json = await res.json();
      if (json?.ok && json.command) {
        setCommands((prev) => [json.command, ...prev]);
        const execResult = await waitForEspCommandExecution(json.command.id);
        if (execResult.executed) {
          setCommands((prev) =>
            prev.map((c) =>
              c.id === json.command.id ? { ...c, status: 'executed' } : c
            )
          );
          showToast(
            'success',
            `ESP8266 merespons (${execResult.latencyMs}ms): Mode Scan Remote aktif selama 30 detik.`
          );
          if (refreshBackendRef.current) void refreshBackendRef.current();
          return { ok: true };
        }
        setCommands((prev) =>
          prev.map((c) =>
            c.id === json.command.id ? { ...c, status: 'timeout' } : c
          )
        );
        const timeoutMsg =
          'ESP8266 tidak merespons perintah scan dalam batas waktu.';
        showToast('error', timeoutMsg);
        return { ok: false, error: timeoutMsg };
      }
      const errMsg = json?.error || 'Gagal mengaktifkan mode scan remote.';
      showToast('error', errMsg);
      return { ok: false, error: errMsg };
    } catch {
      const errMsg = 'Koneksi gagal saat mengirim perintah scan remote.';
      showToast('error', errMsg);
      return { ok: false, error: errMsg };
    }
  };

  const handleTriggerStopLearnIr = async (
    esp32Id: string
  ): Promise<{ ok: boolean; error?: string }> => {
    const node = esp32Nodes.find((n) => n.id === esp32Id);
    try {
      const res = await fetch(getIotApiUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'hardware_command',
          esp32Id,
          esp32Name: node?.name || esp32Id,
          firmwareCommand: 'stop_learn_ir',
        }),
      });
      const json = await res.json();
      if (json?.ok && json.command) {
        setCommands((prev) => [json.command, ...prev]);
        const execResult = await waitForEspCommandExecution(
          json.command.id,
          undefined,
          5000
        );
        if (execResult.executed) {
          setCommands((prev) =>
            prev.map((c) =>
              c.id === json.command.id ? { ...c, status: 'executed' } : c
            )
          );
        }
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  };

  const handleSendTestIrSignal = async (params: {
    esp32Id: string;
    brand: string;
    protocol: string;
    bits: number;
    power: boolean;
    temp: number;
    mode?: ACMode;
    fan?: FanSpeed;
    swing?: boolean;
    label: string;
  }): Promise<{ ok: boolean; error?: string }> => {
    const node = esp32Nodes.find((n) => n.id === params.esp32Id);
    if (!node || !isEsp32Online(node.lastSeen, nowMs)) {
      const msg =
        'Perangkat ESP8266 sedang Offline. Tidak dapat mengirim sinyal tes.';
      showToast('error', msg);
      return { ok: false, error: msg };
    }
    try {
      const res = await fetch(getIotApiUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'test_ir_signal',
          esp32Id: params.esp32Id,
          esp32Name: node?.name || params.esp32Id,
          brand: params.brand,
          protocol: params.protocol,
          bits: params.bits,
          power: params.power,
          temp: params.temp,
          mode: params.mode || 'cool',
          fan: params.fan || 'auto',
          swing: params.swing ?? false,
          label: params.label,
        }),
      });
      const json = await res.json();
      if (json?.ok && json.command) {
        setCommands((prev) => [json.command, ...prev]);
        const execResult = await waitForEspCommandExecution(json.command.id);
        if (execResult.executed) {
          setCommands((prev) =>
            prev.map((c) =>
              c.id === json.command.id ? { ...c, status: 'executed' } : c
            )
          );
          showToast(
            'success',
            `ESP8266 merespons (${execResult.latencyMs}ms): Sinyal ${params.brand || params.protocol} berhasil dipancarkan.`
          );
          if (refreshBackendRef.current) void refreshBackendRef.current();
          return { ok: true };
        }
        setCommands((prev) =>
          prev.map((c) =>
            c.id === json.command.id ? { ...c, status: 'timeout' } : c
          )
        );
        const timeoutMsg = 'ESP8266 tidak merespons perintah tes sinyal.';
        showToast('error', timeoutMsg);
        return { ok: false, error: timeoutMsg };
      }
      return {
        ok: false,
        error: json?.error || 'Gagal mengirim sinyal ke AC.',
      };
    } catch {
      return { ok: false, error: 'Koneksi gagal saat mengirim sinyal ke AC.' };
    }
  };

  const handleApplyDynamicProtocol = async (params: {
    esp32Id: string;
    applianceId?: string;
    protocol: string;
    brand: string;
    bits: number;
    state: ACState;
  }): Promise<{ ok: boolean; error?: string }> => {
    const targetApp = params.applianceId
      ? appliances.find((a) => a.id === params.applianceId)
      : appliances.find((a) => a.esp32Id === params.esp32Id);
    const parentNode = esp32Nodes.find((n) => n.id === params.esp32Id);

    if (!parentNode || !isEsp32Online(parentNode.lastSeen, nowMs)) {
      const msg =
        'Perangkat ESP8266 sedang Offline. Tidak dapat menerapkan protokol.';
      showToast('error', msg);
      return { ok: false, error: msg };
    }

    if (targetApp) {
      setApplyingProtoAppId(targetApp.id);
      setPendingApplianceActions((prev) => ({
        ...prev,
        [targetApp.id]: `Menerapkan ${params.protocol}...`,
      }));
      try {
        const res = await fetch(getIotApiUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'queue_command',
            applianceId: targetApp.id,
            applianceSnapshot: targetApp,
            nodeSnapshot: parentNode,
            nextState: params.state,
            protocol: params.protocol,
            brand: params.brand,
            protocolBits: params.bits,
            source: 'Scanner',
          }),
        });
        const json = await res.json();
        if (json?.ok && json.command) {
          setCommands((prev) => [json.command, ...prev]);
          const execResult = await waitForEspCommandExecution(
            json.command.id,
            json.appliance
          );

          if (execResult.executed) {
            if (json.appliance) {
              setAppliances((prev) =>
                prev.map((a) => (a.id === targetApp.id ? json.appliance : a))
              );
            }
            setCommands((prev) =>
              prev.map((c) =>
                c.id === json.command.id ? { ...c, status: 'executed' } : c
              )
            );
            showToast(
              'success',
              `ESP8266 merespons (${execResult.latencyMs}ms): Protokol ${params.brand} (${params.protocol}) diterapkan pada ${targetApp.name}.`
            );
            if (refreshBackendRef.current) void refreshBackendRef.current();
            return { ok: true };
          }

          setCommands((prev) =>
            prev.map((c) =>
              c.id === json.command.id ? { ...c, status: 'timeout' } : c
            )
          );
          const timeoutMsg =
            'ESP8266 tidak merespons penerapan protokol. Pengaturan AC tidak diubah.';
          showToast('error', timeoutMsg);
          return { ok: false, error: timeoutMsg };
        }
        showToast('error', json?.error || 'Gagal menerapkan protokol AC.');
        return { ok: false, error: json?.error };
      } catch {
        showToast('error', 'Koneksi gagal saat menerapkan protokol AC.');
        return { ok: false, error: 'Koneksi gagal' };
      } finally {
        setApplyingProtoAppId(null);
        setPendingApplianceActions((prev) => {
          const next = { ...prev };
          delete next[targetApp.id];
          return next;
        });
      }
    }

    return handleSendTestIrSignal({
      esp32Id: params.esp32Id,
      brand: params.brand,
      protocol: params.protocol,
      bits: params.bits,
      power: params.state.power,
      temp: params.state.temp,
      mode: params.state.mode,
      fan: params.state.fan,
      swing: params.state.swing,
      label: `Terapkan Protokol ${params.protocol} · ${params.state.power ? 'ON' : 'OFF'} · ${params.state.temp}°C`,
    });
  };

  const handleSaveScannedAppliance = (params: {
    esp32Id: string;
    name: string;
    brand: string;
    protocol: string;
    protocolBits: number;
    irTxPin: IrTxPin;
    tierMethod: string;
    initialState?: ACState;
  }) => {
    const currentTs = nowMs + 1000;
    setNowMs(currentTs);
    const newId = `ac-${currentTs}`;
    const nowIso = new Date(currentTs).toISOString();
    const newAppliance: ACAppliance = {
      id: newId,
      esp32Id: params.esp32Id,
      name: params.name,
      brand: params.brand,
      protocol: params.protocol,
      protocolBits: params.protocolBits,
      irTxPin: params.irTxPin,
      state: params.initialState || {
        power: true,
        temp: 24,
        mode: 'cool',
        fan: 'auto',
        swing: false,
      },
      lastUpdated: nowIso,
      lastSource: 'Scanner',
    };

    const parentHub = esp32Nodes.find((e) => e.id === params.esp32Id);
    const scanCommand: DeviceCommand = {
      id: `cmd-scan-${currentTs}`,
      esp32Id: params.esp32Id,
      esp32Name: parentHub?.name || 'Perangkat Utama',
      applianceId: newId,
      applianceName: params.name,
      source: 'Scanner',
      actionSummary: `${params.tierMethod}: ${params.protocol} (${params.protocolBits}-bit)`,
      payload: buildFullStatePayload(newAppliance, {}),
      status: 'pending',
      createdAt: nowIso,
    };

    setAppliances((prev) => [newAppliance, ...prev]);
    setCommands((prev) => [scanCommand, ...prev]);
    persistIotMutation({
      action: 'upsert_appliance',
      appliance: newAppliance,
      command: scanCommand,
    });
    setSelectedApplianceId(newId);
    setActiveNav('controller');
    showToast('success', `${params.name} berhasil disimpan dan siap dikontrol.`);
  };

  const handleRegenerateToken = (esp32Id: string) => {
    const fresh = generateDeviceToken();
    setEsp32Nodes((prev) =>
      prev.map((node) => {
        if (node.id !== esp32Id) return node;
        const updated = {
          ...node,
          deviceToken: fresh.token,
          tokenHash: fresh.tokenHash,
        };
        persistIotMutation({ action: 'upsert_node', node: updated });
        return updated;
      })
    );
    showToast('success', 'device_token berhasil diperbarui (regenerated).');
  };

  const handleAddEsp32Node = (params: {
    name: string;
    roomLabel: string;
    macAddress: string;
    ipAddress: string;
  }) => {
    const nextTs = nowMs + 1000;
    setNowMs(nextTs);
    const fresh = generateDeviceToken();
    const newNode: ESP32Node = {
      id: `esp8266-${nextTs}`,
      userId: activeUserId,
      name: params.name,
      roomLabel: params.roomLabel,
      macAddress: params.macAddress,
      ipAddress: params.ipAddress,
      firmwareVersion: 'v2.5.0-esp8266',
      deviceToken: fresh.token,
      tokenHash: fresh.tokenHash,
      lastSeen: new Date(nextTs).toISOString(),
      temperature: 0,
      humidity: 0,
      pinout: {
        dht22: 'GPIO 21',
        irRx: 'GPIO 18',
        irTx: 'Multi-Channel 1–4',
      },
      telemetryHistory: [],
    };
    setEsp32Nodes((prev) => [...prev, newNode]);
    persistIotMutation({ action: 'upsert_node', node: newNode });
    showToast('success', `${params.name} tersimpan di Supabase.`);
  };

  const handleUpdateEsp32Node = (
    esp32Id: string,
    updates: {
      name: string;
      roomLabel: string;
      macAddress: string;
      ipAddress: string;
    }
  ) => {
    setEsp32Nodes((prev) =>
      prev.map((node) => {
        if (node.id !== esp32Id) return node;
        const updated = {
          ...node,
          name: updates.name,
          roomLabel: updates.roomLabel,
          macAddress: updates.macAddress,
          ipAddress: updates.ipAddress,
        };
        persistIotMutation({ action: 'upsert_node', node: updated });
        return updated;
      })
    );
    showToast('success', `${updates.name} berhasil diperbarui.`);
  };

  const handleDeleteEsp32Node = (esp32Id: string) => {
    const target = esp32Nodes.find((n) => n.id === esp32Id);
    setEsp32Nodes((prev) => prev.filter((n) => n.id !== esp32Id));
    setAppliances((prev) => prev.filter((a) => a.esp32Id !== esp32Id));
    persistIotMutation({ action: 'delete_node', esp32Id });
    if (target) {
      showToast('warning', `${target.name} dihapus.`);
    }
  };

  const handleUpdateAppliance = (
    applianceId: string,
    updates: {
      name: string;
      esp32Id: string;
      brand?: string;
      protocol: string;
      protocolBits?: number;
      irTxPin: IrTxPin;
    }
  ) => {
    const matchedProto =
      IR_PROTOCOL_CATALOG.find(
        (p) =>
          (!updates.brand || p.brand === updates.brand) &&
          p.protocol === updates.protocol
      ) || IR_PROTOCOL_CATALOG.find((p) => p.protocol === updates.protocol);
    setAppliances((prev) =>
      prev.map((app) => {
        if (app.id !== applianceId) return app;
        const updated = {
          ...app,
          name: updates.name,
          esp32Id: updates.esp32Id,
          protocol: updates.protocol,
          irTxPin: updates.irTxPin,
          brand: updates.brand || matchedProto?.brand || app.brand,
          protocolBits:
            updates.protocolBits || matchedProto?.bits || app.protocolBits,
        };
        persistIotMutation({ action: 'upsert_appliance', appliance: updated });
        return updated;
      })
    );
    showToast('success', `${updates.name} diperbarui.`);
  };

  const handleDeleteAppliance = (applianceId: string) => {
    const target = appliances.find((a) => a.id === applianceId);
    setAppliances((prev) => prev.filter((a) => a.id !== applianceId));
    persistIotMutation({ action: 'delete_appliance', applianceId });
    if (selectedApplianceId === applianceId) {
      const remaining = userAppliances.filter((a) => a.id !== applianceId);
      setSelectedApplianceId(remaining[0]?.id || '');
    }
    if (target) {
      showToast('warning', `${target.name} dihapus.`);
    }
  };

  const handleDeleteLearnedIrCode = async (codeId: string) => {
    const target = learnedIrCodes.find((c) => c.id === codeId);
    setLearnedIrCodes((prev) =>
      prev.filter(
        (c) =>
          c.id !== codeId &&
          !(
            target &&
            c.nodeId === target.nodeId &&
            c.protocol === target.protocol &&
            c.rawHex === target.rawHex
          )
      )
    );
    persistIotMutation({
      action: 'delete_learned_ir',
      codeId,
      nodeId: target?.nodeId,
      protocol: target?.protocol,
      rawHex: target?.rawHex,
    });
    showToast('warning', 'Hasil deteksi sinyal remote dihapus.');
  };

  const onlineDashboardNodes = getOnlineDashboardNodes(userEsp32Nodes, nowMs);
  const offlineDashboardNodes = userEsp32Nodes.filter(
    (n) => !isEsp32Online(n.lastSeen, nowMs)
  );

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-zinc-950 text-slate-900 dark:text-zinc-50 pb-20 lg:pb-10">
      {/* Compact Sticky Top Bar (Strict 3-Zone Contract) */}
      <header className="sticky top-0 z-30 h-14 flex items-center justify-between gap-4 sm:gap-8 px-4 sm:px-6 border-b border-slate-200/80 dark:border-zinc-800/80 backdrop-blur-md bg-white/85 dark:bg-zinc-900/85">
        {/* Zone 1: Brand Wordmark */}
        <button
          type="button"
          onClick={() => setActiveNav('dashboard')}
          className="inline-flex items-center gap-2 text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-zinc-50 whitespace-nowrap shrink-0 text-left"
        >
          <span className="w-7 h-7 rounded-lg bg-gradient-to-br from-sky-600 to-sky-400 text-white flex items-center justify-center shadow-xs shadow-sky-500/30">
            <Snowflake className="w-4 h-4" />
          </span>
          <span>ThermoSync</span>
        </button>

        {/* Zone 2: Desktop Nav Links (only when authenticated) */}
        {currentUser && (
          <nav
            aria-label="Navigasi Utama"
            className="hidden lg:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-zinc-400"
          >
            {(
              [
                { id: 'dashboard', label: 'Dashboard' },
                { id: 'controller', label: 'Remote' },
                { id: 'devices', label: 'Devices' },
                { id: 'history', label: 'Riwayat' },
              ] as { id: NavSection; label: string }[]
            ).map((item) => {
              const active = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveNav(item.id)}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                    active
                      ? 'border-sky-500 text-slate-900 dark:text-zinc-50 font-semibold'
                      : 'border-transparent hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>
        )}

        {/* Zone 3: Top Nav Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsDark((prev) => !prev)}
            aria-label={isDark ? 'Light Mode' : 'Dark Mode'}
            className="h-8 sm:h-9 inline-flex items-center justify-center gap-1 rounded-lg sm:rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-2 sm:px-2.5 text-[11px] sm:text-xs font-medium text-slate-700 dark:text-zinc-300"
          >
            {isDark ? (
              <Sun className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-slate-700" />
            )}
            <span className="hidden sm:inline">
              {isDark ? 'Light' : 'Dark'}
            </span>
          </button>

          {currentUser && (
            <>
              <button
                type="button"
                onClick={() => setIsAuthModalOpen(true)}
                className="h-8 sm:h-9 inline-flex items-center gap-1 rounded-lg sm:rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-2 sm:px-2.5 text-[11px] sm:text-xs font-medium text-slate-700 dark:text-zinc-300"
                title="Akun & Logout"
              >
                <User className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                <span className="truncate max-w-[68px] sm:max-w-[100px]">
                  {currentUser.name.split(' ')[0]}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveNav('controller');
                  setIsAddRemoteOpen(true);
                }}
                className="hidden sm:inline-flex items-center h-9 px-3 text-xs font-bold text-white bg-sky-500 hover:bg-sky-400 rounded-xl transition-colors whitespace-nowrap shrink-0 shadow-xs"
              >
                + Tambah Remote
              </button>
            </>
          )}
        </div>
      </header>

      {/* Toast Notification */}
      <AnimatePresence>
        {toastBanner && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="max-w-7xl mx-auto w-full px-4 sm:px-6 pt-3"
          >
            <div
              role="status"
              className={`rounded-2xl border px-4 py-2.5 text-xs font-semibold flex items-center justify-between gap-2 ${
                toastBanner.type === 'success'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : toastBanner.type === 'warning'
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              }`}
            >
              <div className="flex items-center gap-2 truncate">
                {toastBanner.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span className="truncate">{toastBanner.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setToastBanner(null)}
                className="underline text-[11px] shrink-0"
              >
                Tutup
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* MAIN CONTENT VIEWPORT */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-4 sm:py-6">
        {!authChecked ? (
          <div className="max-w-md mx-auto my-12 rounded-3xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-8 text-center space-y-3 shadow-sm">
            <Loader2 className="w-6 h-6 animate-spin text-sky-500 mx-auto" />
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Memeriksa sesi login...
            </p>
          </div>
        ) : !currentUser ? (
          <div className="max-w-md mx-auto my-8 rounded-3xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 sm:p-7 space-y-5 shadow-md">
            <div className="text-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-sky-500/10 text-sky-500 flex items-center justify-center mx-auto">
                <Shield className="w-6 h-6" />
              </div>
              <h1 className="text-xl font-bold text-slate-900 dark:text-zinc-50">
                Masuk ke ThermoSync
              </h1>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Masukkan email dan password untuk mengakses dashboard kontrol AC.
              </p>
            </div>
            <LoginForm
              onSignIn={(user) => {
                setHasLoadedOnce(false);
                setApiServerStatus('checking');
                setStoredAuthSession(user);
                showToast('success', `Selamat datang, ${user.name}.`);
              }}
            />
          </div>
        ) : (
          <AnimatePresence mode="wait">
            {/* 1. DASHBOARD (/dashboard) — 1 Clean Room Card with Multi-AC & Bulk Power ON/OFF */}
            {activeNav === 'dashboard' && (
              <motion.div
                key="view-dashboard"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
                className="space-y-4 sm:space-y-5"
              >
                {/* Clean Header: Dashboard Kontrol AC + Server API Status */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <h1 className="text-lg sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-50">
                      Dashboard Kontrol AC
                    </h1>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div
                      role="status"
                      className={`h-9 inline-flex items-center gap-2 rounded-xl border px-3 text-xs font-semibold shadow-2xs ${
                        apiServerStatus === 'running'
                          ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : apiServerStatus === 'offline'
                            ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                            : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-300'
                      }`}
                    >
                      <Server className="w-3.5 h-3.5 shrink-0" />
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          apiServerStatus === 'running'
                            ? 'bg-emerald-500 animate-pulse'
                            : apiServerStatus === 'offline'
                              ? 'bg-rose-500'
                              : 'bg-amber-400 animate-pulse'
                        }`}
                      />
                      <span>
                        {apiServerLabel}:{' '}
                        {apiServerStatus === 'running'
                          ? 'Active / Running'
                          : apiServerStatus === 'offline'
                            ? 'Tidak Aktif'
                            : 'Memeriksa...'}
                      </span>
                      {apiServerStatus === 'running' &&
                        apiServerLatencyMs !== null && (
                          <span className="text-[10px] font-mono opacity-75">
                            {apiServerLatencyMs}ms
                          </span>
                        )}
                      <button
                        type="button"
                        onClick={() => {
                          setApiServerStatus('checking');
                          if (refreshBackendRef.current) {
                            void refreshBackendRef.current();
                          }
                        }}
                        aria-label="Cek ulang status Server API"
                        title="Cek ulang status Server API"
                        className="ml-0.5 rounded-md p-0.5 hover:bg-black/5 dark:hover:bg-white/10"
                      >
                        <RefreshCw className="w-3 h-3" />
                      </button>
                    </div>

                    {onlineDashboardNodes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setActiveNav('controller')}
                        className="h-9 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 text-xs font-bold text-slate-800 dark:text-zinc-100 whitespace-nowrap shadow-2xs"
                      >
                        <Sliders className="w-3.5 h-3.5 text-sky-500" />
                        <span>Remote</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Room AC Control Card — Strictly Synchronized with Online ESP8266 */}
                <section className="space-y-4">
                  {isLoadingData ? (
                    <div className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-10 text-center space-y-3 shadow-sm">
                      <Loader2 className="w-6 h-6 animate-spin text-sky-500 mx-auto" />
                      <p className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                        Memuat data perangkat dari Supabase...
                      </p>
                    </div>
                  ) : userEsp32Nodes.length === 0 ? (
                    <div className="rounded-3xl border border-dashed border-slate-300 dark:border-zinc-800 bg-white dark:bg-zinc-900/90 p-8 sm:p-10 text-center space-y-4 shadow-sm">
                      <div className="w-12 h-12 rounded-2xl bg-sky-500/10 text-sky-500 flex items-center justify-center mx-auto">
                        <Cpu className="w-6 h-6" />
                      </div>
                      <div className="space-y-1 max-w-md mx-auto">
                        <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-zinc-50">
                          Belum Ada Perangkat Terdaftar
                        </h2>
                        <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                          Tambahkan area perangkat Anda di menu Devices untuk
                          mulai memantau suhu ruangan serta mengontrol AC.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={() => setActiveNav('devices')}
                          className="h-10 inline-flex items-center gap-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-white px-4 text-xs font-bold shadow-xs"
                        >
                          <Plus className="w-4 h-4" />
                          <span>Tambah Perangkat</span>
                        </button>
                      </div>
                    </div>
                  ) : onlineDashboardNodes.length === 0 ? (
                    <div className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-8 sm:p-12 text-center space-y-5 shadow-sm">
                      <div className="w-14 h-14 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-500 flex items-center justify-center mx-auto">
                        <WifiOff className="w-6 h-6" />
                      </div>
                      <div className="space-y-1.5 max-w-md mx-auto">
                        <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-zinc-50">
                          Perangkat Sedang Terputus
                        </h2>
                        <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 leading-relaxed">
                          Monitoring suhu, listrik AC, dan kontrol unit AC
                          disembunyikan otomatis hingga perangkat kembali
                          terhubung ke WiFi.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {offlineDashboardNodes.map((offNode) => (
                          <span
                            key={offNode.id}
                            className="inline-flex items-center gap-2 rounded-xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 px-3 py-1.5 text-xs text-slate-600 dark:text-zinc-300"
                          >
                            <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
                            <span className="font-semibold text-slate-800 dark:text-zinc-100">
                              {formatFriendlyDeviceName(offNode.name)}
                            </span>
                            <span aria-hidden="true" className="text-slate-300 dark:text-zinc-700">
                              ·
                            </span>
                            <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                              Terakhir aktif {formatLastSeenLabel(offNode.lastSeen, nowMs)}
                            </span>
                          </span>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                        <button
                          type="button"
                          disabled={isRefreshingSync}
                          onClick={() => void handleRefreshLiveSync()}
                          className="h-10 inline-flex items-center gap-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-white px-4 text-xs font-bold shadow-xs disabled:opacity-60 transition-colors"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${
                              isRefreshingSync ? 'animate-spin' : ''
                            }`}
                          />
                          <span>
                            {isRefreshingSync
                              ? 'Memeriksa...'
                              : 'Cek Ulang Koneksi'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveNav('devices')}
                          className="h-10 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-700 dark:text-zinc-200 px-4 text-xs font-bold transition-colors"
                        >
                          <Cpu className="w-3.5 h-3.5 text-sky-500" />
                          <span>Buka Devices</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    onlineDashboardNodes.map((node) => {
                    const online = true;
                    const roomAppliances = userAppliances.filter(
                      (a) => a.esp32Id === node.id
                    );
                    const activeHubAcs = roomAppliances.filter(
                      (a) => a.state.power
                    );
                    const inactiveHubAcs = roomAppliances.filter(
                      (a) => !a.state.power
                    );
                    const showChannelBadge = hasMultipleActiveChannels(
                      userAppliances,
                      node.id
                    );
                    const isConfirmingBulkOff = confirmBulkOffHubId === node.id;
                    const hasLiveDht = node.temperature > 0 || node.humidity > 0;
                    const hasLivePzem = hasPzemReading(node.pzem);

                    return (
                      <div
                        key={node.id}
                        className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-4 sm:p-6 space-y-5 shadow-sm"
                      >
                        {/* Card Header: Room Name, Status Pill, Realtime Sensor Output (only when ESP sends live sensor data), and Bulk Power ON/OFF */}
                        <div className="flex flex-col gap-4 pb-4 border-b border-slate-100 dark:border-zinc-800/80">
                          <div className="flex flex-col gap-3.5">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2.5">
                                <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-zinc-50 truncate">
                                  {formatFriendlyDeviceName(node.name)}
                                </h2>
                                <span
                                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                    online
                                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25'
                                      : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/25'
                                  }`}
                                >
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full ${
                                      online ? 'bg-emerald-500' : 'bg-rose-500'
                                    }`}
                                  />
                                  <span>{online ? 'Online' : 'Offline'}</span>
                                </span>
                              </div>
                              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                <span>{node.roomLabel}</span>
                                {node.wifiSsid && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono text-[11px] text-slate-600 dark:text-zinc-300">
                                      WiFi {node.wifiSsid}
                                      {typeof node.rssi === 'number'
                                        ? ` (${node.rssi} dBm · ${evaluateRssiStatus(node.rssi).label})`
                                        : ''}
                                    </span>
                                  </>
                                )}
                                {node.ipAddress && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono text-[11px]">
                                      {node.ipAddress}
                                    </span>
                                  </>
                                )}
                                <span aria-hidden="true">·</span>
                                <span>{formatLastSeenLabel(node.lastSeen, nowMs)}</span>
                              </p>
                            </div>

                            {/* Prominent Real-Time Sensor Bar (only for active live sensors) & Large Master AC Controls */}
                            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                              {(hasLiveDht || hasLivePzem) && (
                                <div
                                  className={`w-full lg:w-auto grid ${
                                    hasLiveDht && hasLivePzem
                                      ? 'grid-cols-3'
                                      : hasLiveDht
                                      ? 'grid-cols-2'
                                      : 'grid-cols-1'
                                  } sm:inline-flex items-center divide-x divide-slate-200 dark:divide-zinc-800 sm:divide-x-0 sm:gap-5 rounded-2xl bg-slate-50 dark:bg-zinc-950 border border-slate-200/80 dark:border-zinc-800 py-3 sm:px-6 sm:py-3.5 font-mono tabular-nums`}
                                >
                                  {hasLiveDht && (
                                    <>
                                      <span className="inline-flex items-center justify-center sm:justify-start gap-1.5 sm:gap-2 px-2 sm:px-0 font-bold text-lg sm:text-3xl tracking-tight text-slate-900 dark:text-zinc-50 whitespace-nowrap">
                                        <Thermometer className="w-4 h-4 sm:w-6 sm:h-6 text-sky-500 shrink-0" />
                                        <span>
                                          {node.temperature > 0
                                            ? `${node.temperature.toFixed(1)}°C`
                                            : '--°C'}
                                        </span>
                                      </span>
                                      <span
                                        aria-hidden="true"
                                        className="hidden sm:block h-7 w-px bg-slate-200 dark:bg-zinc-800"
                                      />
                                      <span className="inline-flex items-center justify-center sm:justify-start gap-1.5 sm:gap-2 px-2 sm:px-0 font-bold text-lg sm:text-3xl tracking-tight text-slate-700 dark:text-zinc-200 whitespace-nowrap">
                                        <Droplets className="w-4 h-4 sm:w-6 sm:h-6 text-sky-400 shrink-0" />
                                        <span>
                                          {node.humidity > 0
                                            ? `${node.humidity}%`
                                            : '--%'}
                                        </span>
                                      </span>
                                    </>
                                  )}
                                  {hasLivePzem && (
                                    <>
                                      {hasLiveDht && (
                                        <span
                                          aria-hidden="true"
                                          className="hidden sm:block h-7 w-px bg-slate-200 dark:bg-zinc-800"
                                        />
                                      )}
                                      <span className="inline-flex items-center justify-center sm:justify-start gap-1.5 sm:gap-2 px-2 sm:px-0 font-bold text-lg sm:text-3xl tracking-tight text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                                        <Zap className="w-4 h-4 sm:w-6 sm:h-6 text-amber-500 shrink-0" />
                                        <span>
                                          {formatPzemPower(node.pzem?.power).value}{' '}
                                          {formatPzemPower(node.pzem?.power).unit}
                                        </span>
                                      </span>
                                    </>
                                  )}
                                </div>
                              )}

                              {isConfirmingBulkOff ? (
                                <div className="min-h-[48px] sm:min-h-[56px] flex flex-wrap items-center justify-between sm:justify-start gap-2.5 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-sm">
                                  <span className="font-semibold text-rose-700 dark:text-rose-300">
                                    Matikan {activeHubAcs.length} AC?
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleBulkPowerHub(node.id, false)
                                      }
                                      className="h-9 rounded-xl bg-rose-600 hover:bg-rose-500 text-white px-4 font-bold"
                                    >
                                      Ya
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmBulkOffHubId(null)}
                                      className="h-9 rounded-xl border border-slate-300 dark:border-zinc-700 px-3.5 font-medium"
                                    >
                                      Batal
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="grid grid-cols-2 sm:flex items-center gap-2.5 w-full lg:w-auto">
                                  <button
                                    type="button"
                                    disabled={inactiveHubAcs.length === 0}
                                    onClick={() =>
                                      handleBulkPowerHub(node.id, true)
                                    }
                                    className="h-12 sm:h-14 inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:bg-emerald-500/10 hover:border-emerald-500/50 hover:text-emerald-600 dark:hover:text-emerald-400 px-4 sm:px-6 text-sm sm:text-base font-bold text-slate-800 dark:text-zinc-100 disabled:opacity-50 transition-colors whitespace-nowrap"
                                    title="Nyalakan seluruh AC"
                                  >
                                    <Power className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-500 shrink-0" />
                                    <span>Nyalakan Semua</span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={activeHubAcs.length === 0}
                                    onClick={() =>
                                      setConfirmBulkOffHubId(node.id)
                                    }
                                    className="h-12 sm:h-14 inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:bg-rose-500/10 hover:border-rose-500/50 hover:text-rose-600 dark:hover:text-rose-400 px-4 sm:px-6 text-sm sm:text-base font-bold text-slate-800 dark:text-zinc-100 disabled:opacity-50 transition-colors whitespace-nowrap"
                                    title="Matikan seluruh AC"
                                  >
                                    <PowerOff className="w-4 h-4 sm:w-5 sm:h-5 text-rose-500 shrink-0" />
                                    <span>Matikan Semua</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Full-Width Sparkline Section only rendered when DHT22 has live realtime output */}
                          {hasLiveDht && node.telemetryHistory.length >= 2 && (
                            <div className="w-full">
                              <div className="w-full rounded-2xl bg-slate-50/70 dark:bg-zinc-950/60 border border-slate-200/70 dark:border-zinc-800/80 px-4 py-3">
                                <SparklineChart
                                  data={node.telemetryHistory}
                                  accentColor={online ? '#38BDF8' : '#71717A'}
                                  height={52}
                                />
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Modul PZEM-004T v4.0 — only rendered when ESP sends live PZEM output */}
                        {hasLivePzem && (
                          <PzemTelemetryPanel
                            pzem={node.pzem}
                            online={online}
                            onResetEnergy={() => handleResetEnergyNode(node)}
                            isResettingEnergy={resettingEnergyNodeId === node.id}
                          />
                        )}

                        {/* Sub-Grid Multi-AC */}
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                          {roomAppliances.map((ac) => {
                            const chInfo = getIrChannelInfo(ac.irTxPin);
                            const queueItem = bulkQueueStatus[ac.id];
                            const pendingActionLabel =
                              pendingApplianceActions[ac.id];
                            const isAcBusy = Boolean(
                              pendingActionLabel || queueItem
                            );
                            const ModeIcon =
                              ac.state.mode === 'cool'
                                ? Snowflake
                                : ac.state.mode === 'dry'
                                ? Droplets
                                : ac.state.mode === 'fan'
                                ? Wind
                                : Sparkles;

                            return (
                              <div
                                key={ac.id}
                                className={`rounded-2xl border p-4 flex flex-col justify-between gap-3.5 transition-all ${
                                  isAcBusy
                                    ? 'border-amber-500/50 bg-amber-500/5'
                                    : ac.state.power
                                    ? 'border-slate-200/90 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-950/90'
                                    : 'border-slate-200/60 dark:border-zinc-800/60 bg-slate-50/30 dark:bg-zinc-950/40'
                                }`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <h3 className="text-sm font-bold text-slate-900 dark:text-zinc-100 truncate">
                                        {ac.name}
                                      </h3>
                                      {showChannelBadge && (
                                        <span className="rounded-md bg-sky-500/10 border border-sky-500/25 text-sky-600 dark:text-sky-400 px-1.5 py-0.5 text-[10px] font-mono font-bold shrink-0">
                                          {chInfo.shortBadge}
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                                      {ac.brand} · {ac.protocol}
                                    </p>
                                  </div>

                                  {/* Quick Toggle Power ON/OFF or Real-Time ESP8266 Execution Spinner */}
                                  {pendingActionLabel ? (
                                    <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-1.5 text-[11px] font-mono font-bold text-amber-600 dark:text-amber-400 shrink-0">
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      <span>{pendingActionLabel}</span>
                                    </div>
                                  ) : queueItem ? (
                                    <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-1 text-[11px] font-mono font-bold text-amber-600 dark:text-amber-400 shrink-0">
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      <span>
                                        #{queueItem.step}/{queueItem.total}
                                      </span>
                                    </div>
                                  ) : (
                                    <motion.button
                                      whileTap={{ scale: 0.94 }}
                                      type="button"
                                      disabled={!online || isAcBusy}
                                      aria-label={`Toggle Power ${ac.name}`}
                                      onClick={() =>
                                        handleDispatchStateChange(
                                          ac.id,
                                          { power: !ac.state.power },
                                          'Web'
                                        )
                                      }
                                      className={`w-10 h-10 rounded-full flex items-center justify-center transition-all shrink-0 disabled:opacity-40 ${
                                        ac.state.power
                                          ? 'bg-emerald-500 text-zinc-950 shadow-sm shadow-emerald-500/30'
                                          : 'bg-slate-200 dark:bg-zinc-800 text-slate-500 dark:text-zinc-400'
                                      }`}
                                    >
                                      <Power className="w-4 h-4" />
                                    </motion.button>
                                  )}
                                </div>

                                {/* Dynamic Protocol Quick Selector (Metode 1 on Dashboard AC Card) */}
                                <div className="flex items-center gap-1.5 pt-2 border-t border-slate-200/60 dark:border-zinc-800/70">
                                  <select
                                    aria-label={`Protokol IR ${ac.name}`}
                                    disabled={isAcBusy}
                                    value={
                                      dashboardProtoDrafts[ac.id] ||
                                      ac.protocol.toUpperCase()
                                    }
                                    onChange={(e) =>
                                      setDashboardProtoDrafts((prev) => ({
                                        ...prev,
                                        [ac.id]: e.target.value,
                                      }))
                                    }
                                    className="flex-1 min-w-0 h-8 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-2 text-[11px] font-semibold text-slate-700 dark:text-zinc-200 disabled:opacity-50"
                                  >
                                    {DYNAMIC_IR_PROTOCOL_OPTIONS.map((opt) => (
                                      <option
                                        key={opt.protocol}
                                        value={opt.protocol}
                                      >
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    disabled={
                                      applyingProtoAppId === ac.id || isAcBusy
                                    }
                                    onClick={() => {
                                      const chosenProto = (
                                        dashboardProtoDrafts[ac.id] ||
                                        ac.protocol
                                      ).toUpperCase();
                                      const opt =
                                        getDynamicProtocolOption(chosenProto);
                                      void handleApplyDynamicProtocol({
                                        esp32Id: ac.esp32Id,
                                        applianceId: ac.id,
                                        protocol: opt.protocol,
                                        brand: opt.brand,
                                        bits: opt.bits,
                                        state: ac.state,
                                      });
                                    }}
                                    className="h-8 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/25 px-2.5 text-[11px] font-bold text-sky-600 dark:text-sky-400 whitespace-nowrap shrink-0 disabled:opacity-50 transition-colors inline-flex items-center gap-1"
                                  >
                                    {applyingProtoAppId === ac.id ? (
                                      <>
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        <span>ESP...</span>
                                      </>
                                    ) : (
                                      'Terapkan'
                                    )}
                                  </button>
                                </div>

                                {/* Bottom Row: Target Temperature & Link to /control/[applianceId] */}
                                <div className="flex items-center justify-between pt-2.5 border-t border-slate-200/60 dark:border-zinc-800/70">
                                  <div className="flex items-center gap-2 font-mono tabular-nums text-xs">
                                    <span
                                      className={`font-bold ${
                                        ac.state.power
                                          ? 'text-emerald-600 dark:text-emerald-400'
                                          : 'text-slate-400 dark:text-zinc-500'
                                      }`}
                                    >
                                      {ac.state.power ? 'ON' : 'OFF'}
                                    </span>
                                    <span className="text-slate-300 dark:text-zinc-700">
                                      ·
                                    </span>
                                    <span className="text-sm font-bold text-slate-900 dark:text-zinc-100">
                                      {ac.state.temp}°C
                                    </span>
                                    <span className="text-slate-300 dark:text-zinc-700">
                                      ·
                                    </span>
                                    <span className="inline-flex items-center gap-1 uppercase text-slate-500 dark:text-zinc-400">
                                      <ModeIcon className="w-3 h-3 text-sky-500" />
                                      <span>{ac.state.mode}</span>
                                    </span>
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedApplianceId(ac.id);
                                      setActiveNav('controller');
                                    }}
                                    className="h-8 inline-flex items-center gap-1 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 px-3 text-xs font-bold text-sky-600 dark:text-sky-400 hover:border-sky-500/40 transition-colors"
                                  >
                                    <span>Kontrol</span>
                                    <ArrowUpRight className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  }))}
                </section>
              </motion.div>
            )}

            {/* 2. UNIFIED REMOTE AC & SCANNER */}
            {activeNav === 'controller' && (
              <motion.div
                key="view-controller"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
              >
                <UniversalACController
                  appliances={userAppliances}
                  esp32Nodes={userEsp32Nodes}
                  learnedIrCodes={learnedIrCodes}
                  selectedApplianceId={selectedApplianceId}
                  nowMs={nowMs}
                  isAddRemoteOpen={isAddRemoteOpen}
                  onAddRemoteOpenChange={setIsAddRemoteOpen}
                  pendingApplianceActions={pendingApplianceActions}
                  onSelectAppliance={setSelectedApplianceId}
                  onDispatchStateChange={handleDispatchStateChange}
                  syncState={syncState}
                  onRefreshSync={() => handleRefreshLiveSync()}
                  onTriggerLearnIr={handleTriggerLearnIr}
                  onTriggerStopLearnIr={handleTriggerStopLearnIr}
                  onSendTestIrSignal={handleSendTestIrSignal}
                  onApplyDynamicProtocol={handleApplyDynamicProtocol}
                  onSaveScannedAppliance={handleSaveScannedAppliance}
                  onDeleteLearnedIrCode={handleDeleteLearnedIrCode}
                />
              </motion.div>
            )}

            {/* 4. DEVICE MANAGEMENT (/devices) */}
            {activeNav === 'devices' && (
              <motion.div
                key="view-devices"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
              >
                <DevicesManagement
                  esp32Nodes={userEsp32Nodes}
                  appliances={userAppliances}
                  nowMs={nowMs}
                  onRegenerateToken={handleRegenerateToken}
                  onAddEsp32Node={handleAddEsp32Node}
                  onUpdateEsp32Node={handleUpdateEsp32Node}
                  onDeleteEsp32Node={handleDeleteEsp32Node}
                  onUpdateAppliance={handleUpdateAppliance}
                  onDeleteAppliance={handleDeleteAppliance}
                />
              </motion.div>
            )}

            {/* 5. HISTORY / RIWAYAT (/history) */}
            {activeNav === 'history' && (
              <motion.div
                key="view-history"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
              >
                <HistoryActivityView
                  commands={userCommands}
                  telemetryHistoryLogs={telemetryHistoryLogs}
                  onClearHistory={() => {
                    setCommands((prev) =>
                      prev.filter((c) => !userHubIds.has(c.esp32Id))
                    );
                    persistIotMutation({
                      action: 'clear_history',
                      esp32Ids: Array.from(userHubIds),
                    });
                    showToast('warning', 'Log akun ini dihapus.');
                  }}
                />
              </motion.div>
            )}
          </AnimatePresence>
        )}
      </main>

      {/* MOBILE FIXED BOTTOM TAB BAR (< 1024px, only when authenticated) */}
      {currentUser && (
        <nav
          aria-label="Navigasi Bawah Mobile"
          className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md border-t border-slate-200 dark:border-zinc-800 grid grid-cols-4 items-center px-1"
        >
          {(
            [
              { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
              { id: 'controller', label: 'Remote', icon: Sliders },
              { id: 'devices', label: 'Devices', icon: Cpu },
              { id: 'history', label: 'Riwayat', icon: History },
            ] as {
              id: NavSection;
              label: string;
              icon: React.ComponentType<{ className?: string }>;
            }[]
          ).map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`min-h-[48px] flex flex-col items-center justify-center rounded-xl text-[10px] font-semibold tracking-tight transition-colors ${
                  active
                    ? 'text-sky-500'
                    : 'text-slate-500 dark:text-zinc-400'
                }`}
              >
                <Icon className="w-5 h-5 mb-0.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* AUTH MODAL */}
      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => setIsAuthModalOpen(false)}
        currentUser={currentUser}
        onSignIn={(user) => {
          setHasLoadedOnce(false);
          setApiServerStatus('checking');
          setStoredAuthSession(user);
          const firstUserHub = esp32Nodes.find(
            (n) => !n.userId || n.userId === user.id || n.userId === 'user-demo-1'
          );
          if (firstUserHub) {
            const firstAc = appliances.find(
              (a) => a.esp32Id === firstUserHub.id
            );
            if (firstAc) setSelectedApplianceId(firstAc.id);
          }
          showToast('success', `Selamat datang, ${user.name}.`);
        }}
        onSignOut={() => {
          void getSupabaseClient().auth.signOut();
          setStoredAuthSession(null);
          setHasLoadedOnce(false);
          setActiveNav('dashboard');
          showToast('warning', 'Sesi keluar.');
        }}
      />
    </div>
  );
}
