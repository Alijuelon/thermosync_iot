'use client';

import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Power,
  PowerOff,
  Minus,
  Plus,
  Snowflake,
  Droplets,
  Sparkles,
  Wind,
  Fan,
  ArrowUpDown,
  Radio,
  Wifi,
  WifiOff,
  CheckCircle2,
  Loader2,
  AlertTriangle,
  Thermometer,
  RefreshCw,
  Square,
  ArrowLeft,
  ArrowRight,
  Trash2,
  X,
  Send,
  RotateCcw,
  ChevronRight,
} from 'lucide-react';
import {
  isEsp32Online,
  formatLastSeenLabel,
  clampTemperature,
  getIrChannelInfo,
  matchCapturedProtocolToProfile,
  detectSamePinBrandCollision,
  MIN_AC_TEMP,
  MAX_AC_TEMP,
  formatFriendlyDeviceName,
  hasAcDraftChanged,
  formatAcDraftSummary,
  suggestUniqueRemoteName,
  type ACAppliance,
  type ESP32Node,
  type ACState,
  type ACMode,
  type FanSpeed,
  type CommandSource,
  type IrTxPin,
  type LearnedIrCode,
} from '@/lib/iot-engine';

interface UniversalACControllerProps {
  appliances: ACAppliance[];
  esp32Nodes: ESP32Node[];
  learnedIrCodes?: LearnedIrCode[];
  selectedApplianceId: string;
  nowMs: number;
  isAddRemoteOpen: boolean;
  onAddRemoteOpenChange: (open: boolean) => void;
  initialEsp32Id?: string;
  pendingApplianceActions?: Record<string, string>;
  onSelectAppliance: (id: string) => void;
  onDispatchStateChange: (
    applianceId: string,
    nextPartial: Partial<ACState>,
    source?: CommandSource,
    options?: { simulateTimeout?: boolean }
  ) => Promise<boolean | void>;
  syncState: {
    status: 'idle' | 'sending' | 'confirmed' | 'remote_synced' | 'timeout_error';
    message: string;
    latencyMs?: number;
  };
  syncByAppId?: Record<
    string,
    {
      status: 'sending' | 'confirmed' | 'timeout_error';
      message: string;
      latencyMs?: number;
    }
  >;
  onRefreshSync: () => Promise<void> | void;
  onTriggerLearnIr?: (
    esp32Id: string
  ) => Promise<{ ok: boolean; error?: string } | void>;
  onTriggerStopLearnIr?: (
    esp32Id: string
  ) => Promise<{ ok: boolean; error?: string } | void>;
  onSendTestIrSignal?: (params: {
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
  }) => Promise<{ ok: boolean; error?: string }>;
  onApplyDynamicProtocol?: (params: {
    esp32Id: string;
    applianceId?: string;
    protocol: string;
    brand: string;
    bits: number;
    state: ACState;
  }) => Promise<{ ok: boolean; error?: string }>;
  onSaveScannedAppliance?: (params: {
    esp32Id: string;
    name: string;
    brand: string;
    protocol: string;
    protocolBits: number;
    irTxPin: IrTxPin;
    tierMethod: string;
    initialState?: ACState;
  }) => void;
  onDeleteLearnedIrCode?: (codeId: string) => Promise<void> | void;
}

const ROOM_NAME_PRESETS = [
  'AC Kamar Utama',
  'AC Ruang Tamu',
  'AC Ruang Kerja',
  'AC Kamar Anak',
];

type AddRemoteStep = 'scan' | 'detected';

export function UniversalACController({
  appliances,
  esp32Nodes,
  learnedIrCodes = [],
  selectedApplianceId,
  nowMs,
  isAddRemoteOpen,
  onAddRemoteOpenChange,
  initialEsp32Id,
  pendingApplianceActions = {},
  onSelectAppliance,
  onDispatchStateChange,
  syncState,
  syncByAppId = {},
  onRefreshSync,
  onTriggerLearnIr,
  onTriggerStopLearnIr,
  onSendTestIrSignal,
  onApplyDynamicProtocol,
  onSaveScannedAppliance,
  onDeleteLearnedIrCode,
}: UniversalACControllerProps) {
  const onlineNodes = esp32Nodes.filter((n) => isEsp32Online(n.lastSeen, nowMs));
  const [selectedEsp32Id, setSelectedEsp32Id] = useState<string>(
    initialEsp32Id || onlineNodes[0]?.id || esp32Nodes[0]?.id || ''
  );

  const activeNodeId = esp32Nodes.some((n) => n.id === selectedEsp32Id)
    ? selectedEsp32Id
    : onlineNodes[0]?.id || esp32Nodes[0]?.id || '';

  const primaryHub =
    esp32Nodes.find((n) => n.id === activeNodeId) ||
    onlineNodes[0] ||
    esp32Nodes[0] ||
    null;
  const primaryHubOnline = primaryHub
    ? isEsp32Online(primaryHub.lastSeen, nowMs)
    : false;
  const primaryLastSeen = primaryHub
    ? formatLastSeenLabel(primaryHub.lastSeen, nowMs)
    : '-';

  const [isRefreshingHeader, setIsRefreshingHeader] = useState<boolean>(false);

  // Per-remote Pop-up controller state (strictly keyed by ac.id so every remote has independent staged controls)
  const [popupApplianceId, setPopupApplianceId] = useState<string | null>(null);
  const [draftByAppId, setDraftByAppId] = useState<Record<string, ACState>>({});
  const [sendingPopupAppId, setSendingPopupAppId] = useState<string | null>(
    null
  );

  const popupAppliance = popupApplianceId
    ? appliances.find((a) => a.id === popupApplianceId) || null
    : null;

  const getDraftForAppliance = (ac: ACAppliance): ACState => {
    const existing = draftByAppId[ac.id];
    if (existing) return existing;
    return {
      power: ac.state.power,
      temp: clampTemperature(ac.state.temp),
      mode: ac.state.mode,
      fan: ac.state.fan,
      swing: ac.state.swing,
    };
  };

  const updateDraftForAppliance = (
    ac: ACAppliance,
    updater: (prev: ACState) => ACState
  ) => {
    setDraftByAppId((prev) => {
      const base = prev[ac.id] || {
        power: ac.state.power,
        temp: clampTemperature(ac.state.temp),
        mode: ac.state.mode,
        fan: ac.state.fan,
        swing: ac.state.swing,
      };
      return {
        ...prev,
        [ac.id]: updater(base),
      };
    });
  };

  const clearDraftForAppliance = (appId: string) => {
    setDraftByAppId((prev) => {
      if (!(appId in prev)) return prev;
      const next = { ...prev };
      delete next[appId];
      return next;
    });
  };

  const draftState = popupAppliance
    ? getDraftForAppliance(popupAppliance)
    : null;

  const openRemotePopup = (ac: ACAppliance) => {
    onSelectAppliance(ac.id);
    setPopupApplianceId(ac.id);
  };

  const closeRemotePopup = () => {
    setPopupApplianceId(null);
  };

  useEffect(() => {
    if (!popupApplianceId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPopupApplianceId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [popupApplianceId]);

  // Integrated Scan -> Detect -> Test -> Name & Save states inside Tambah Remote modal
  const nodeLearnedCodes = learnedIrCodes.filter(
    (code) => !activeNodeId || code.nodeId === activeNodeId
  );
  const [addStep, setAddStep] = useState<AddRemoteStep>('scan');
  const [isListeningIr, setIsListeningIr] = useState<boolean>(false);
  const [baselineTopCodeId, setBaselineTopCodeId] = useState<string>(
    nodeLearnedCodes[0]?.id || ''
  );
  const [scanSecondsLeft, setScanSecondsLeft] = useState<number>(0);
  const [isActivatingLearn, setIsActivatingLearn] = useState<boolean>(false);
  const [isStoppingLearn, setIsStoppingLearn] = useState<boolean>(false);
  const [learnFeedback, setLearnFeedback] = useState<string>('');

  const [selectedCodeId, setSelectedCodeId] = useState<string>('');
  const [confirmDeleteCodeId, setConfirmDeleteCodeId] = useState<string | null>(
    null
  );
  const [testingActionKey, setTestingActionKey] = useState<string | null>(null);
  const [testedSuccessCodeIds, setTestedSuccessCodeIds] = useState<
    Record<string, boolean>
  >({});
  const [lastTestedPower, setLastTestedPower] = useState<boolean>(true);
  const [controlFeedback, setControlFeedback] = useState<string>('');
  const [customApplianceName, setCustomApplianceName] = useState<string | null>(
    null
  );
  const [nameError, setNameError] = useState<string>('');
  const [isApplyingExisting, setIsApplyingExisting] = useState<boolean>(false);

  const selectedIrTxPin: IrTxPin = 23;
  const selectedChannelInfo = getIrChannelInfo(selectedIrTxPin);
  const hubAppliances = appliances.filter((a) => a.esp32Id === activeNodeId);
  const existingPrimaryAppliance = hubAppliances[0] || appliances[0] || null;

  const topNodeCode = nodeLearnedCodes[0] || learnedIrCodes[0] || null;
  const hasNewCodeDetected = Boolean(
    isListeningIr && topNodeCode && topNodeCode.id !== baselineTopCodeId
  );
  const effectiveIsListening =
    isAddRemoteOpen && primaryHubOnline && isListeningIr && !hasNewCodeDetected;
  const effectiveAddStep: AddRemoteStep = hasNewCodeDetected
    ? 'detected'
    : addStep === 'detected' && nodeLearnedCodes.length > 0
    ? 'detected'
    : 'scan';

  const activeCapture: LearnedIrCode | null = hasNewCodeDetected
    ? topNodeCode
    : (selectedCodeId
        ? nodeLearnedCodes.find((c) => c.id === selectedCodeId)
        : null) ||
      topNodeCode ||
      null;

  const activeMatchedProfile = activeCapture
    ? matchCapturedProtocolToProfile(
        activeCapture.protocol,
        activeCapture.bits,
        activeCapture.rawHex
      )
    : null;

  const applianceName =
    customApplianceName !== null
      ? customApplianceName
      : activeMatchedProfile
      ? suggestUniqueRemoteName(
          `AC ${activeMatchedProfile.brand}`,
          appliances.map((a) => a.name)
        )
      : '';

  const samePinCollision = activeMatchedProfile
    ? detectSamePinBrandCollision(appliances, {
        esp32Id: activeNodeId,
        brand: activeMatchedProfile.brand,
        protocol: activeMatchedProfile.protocol,
        irTxPin: selectedIrTxPin,
      })
    : null;

  // Background polling while Tambah Remote modal is open (fast 2s during scan, 3s on detected)
  useEffect(() => {
    if (!isAddRemoteOpen) return;

    const pollIntervalMs = effectiveIsListening ? 2000 : 3500;
    const pollTimer = setInterval(() => {
      void onRefreshSync();
    }, pollIntervalMs);

    if (!effectiveIsListening) {
      return () => {
        clearInterval(pollTimer);
      };
    }

    const countdownTimer = setInterval(() => {
      setScanSecondsLeft((prev) => {
        if (prev <= 1) {
          setIsListeningIr(false);
          setLearnFeedback('Waktu scan 30 detik selesai.');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      clearInterval(countdownTimer);
      clearInterval(pollTimer);
    };
  }, [isAddRemoteOpen, effectiveIsListening, onRefreshSync]);

  const handleOpenAddRemote = () => {
    setBaselineTopCodeId(topNodeCode?.id || '');
    setAddStep('scan');
    setIsListeningIr(false);
    setScanSecondsLeft(0);
    setLearnFeedback('');
    setControlFeedback('');
    setCustomApplianceName(null);
    setNameError('');
    onAddRemoteOpenChange(true);
  };

  const handleCloseAddRemote = () => {
    if (isListeningIr && activeNodeId && onTriggerStopLearnIr) {
      void onTriggerStopLearnIr(activeNodeId);
    }
    setIsListeningIr(false);
    setScanSecondsLeft(0);
    setBaselineTopCodeId(topNodeCode?.id || '');
    onAddRemoteOpenChange(false);
  };

  useEffect(() => {
    if (!isAddRemoteOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isListeningIr && activeNodeId && onTriggerStopLearnIr) {
          void onTriggerStopLearnIr(activeNodeId);
        }
        setIsListeningIr(false);
        setScanSecondsLeft(0);
        setBaselineTopCodeId(topNodeCode?.id || '');
        onAddRemoteOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isAddRemoteOpen,
    isListeningIr,
    activeNodeId,
    onTriggerStopLearnIr,
    topNodeCode,
    onAddRemoteOpenChange,
  ]);

  const handleStartRemoteScan = async () => {
    if (!activeNodeId || !onTriggerLearnIr || !primaryHubOnline) return;
    setBaselineTopCodeId(topNodeCode?.id || '');
    setAddStep('scan');
    setIsActivatingLearn(true);
    setLearnFeedback('');
    setControlFeedback('');
    try {
      const res = await onTriggerLearnIr(activeNodeId);
      if (res && res.ok === false) {
        setIsListeningIr(false);
        setScanSecondsLeft(0);
        setLearnFeedback(res.error || 'ESP8266 tidak merespons.');
        return;
      }
      setSelectedCodeId('');
      setCustomApplianceName(null);
      setIsListeningIr(true);
      setScanSecondsLeft(30);
    } finally {
      setIsActivatingLearn(false);
    }
  };

  const handleStopRemoteScan = async () => {
    if (!activeNodeId || !onTriggerStopLearnIr) {
      setIsListeningIr(false);
      setScanSecondsLeft(0);
      return;
    }
    setIsStoppingLearn(true);
    try {
      await onTriggerStopLearnIr(activeNodeId);
      setIsListeningIr(false);
      setScanSecondsLeft(0);
    } finally {
      setIsStoppingLearn(false);
    }
  };

  const handleQuickTestPower = async (
    item: LearnedIrCode,
    targetPower: boolean
  ) => {
    if (!activeNodeId || !onSendTestIrSignal || !primaryHubOnline) return;
    const matched = matchCapturedProtocolToProfile(
      item.protocol,
      item.bits,
      item.rawHex
    );
    setIsListeningIr(false);
    setBaselineTopCodeId(topNodeCode?.id || '');
    setSelectedCodeId(item.id);
    setAddStep('detected');

    const key = `${item.id}:${targetPower ? 'on' : 'off'}`;
    setTestingActionKey(key);
    const actionLabel = targetPower ? 'Tes ON' : 'Tes OFF';
    setControlFeedback('');
    try {
      const res = await onSendTestIrSignal({
        esp32Id: activeNodeId,
        brand: matched.brand,
        protocol: matched.protocol,
        bits: matched.bits,
        power: targetPower,
        temp: 24,
        mode: 'cool',
        fan: 'auto',
        swing: false,
        label: `${actionLabel} · ${matched.brand} (${matched.protocol})`,
      });
      if (res.ok) {
        setLastTestedPower(targetPower);
        setTestedSuccessCodeIds((prev) => ({ ...prev, [item.id]: true }));
      }
      setControlFeedback(
        res.ok
          ? `${actionLabel} (${matched.brand}) merespons! Jika AC berbunyi/menyala, beri nama lalu simpan.`
          : res.error || 'Gagal mengirim sinyal ke AC.'
      );
    } finally {
      setTestingActionKey(null);
    }
  };

  const handleConfirmDeleteSignal = async (item: LearnedIrCode) => {
    setConfirmDeleteCodeId(null);
    if (selectedCodeId === item.id) setSelectedCodeId('');
    if (baselineTopCodeId === item.id) {
      const nextRemaining = nodeLearnedCodes.find((c) => c.id !== item.id);
      setBaselineTopCodeId(nextRemaining?.id || '');
    }
    if (onDeleteLearnedIrCode) {
      await onDeleteLearnedIrCode(item.id);
    }
  };

  const handleSaveNewRemote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMatchedProfile || !onSaveScannedAppliance) return;
    const trimmed = applianceName.trim();
    if (!trimmed) {
      setNameError('Nama remote wajib diisi.');
      return;
    }

    setBaselineTopCodeId(topNodeCode?.id || '');
    onAddRemoteOpenChange(false);
    onSaveScannedAppliance({
      esp32Id: activeNodeId,
      name: trimmed,
      brand: activeMatchedProfile.brand,
      protocol: activeMatchedProfile.protocol,
      protocolBits: activeMatchedProfile.bits,
      irTxPin: selectedIrTxPin,
      tierMethod: `Scan Remote (${selectedChannelInfo.shortBadge})`,
      initialState: {
        power: lastTestedPower,
        temp: 24,
        mode: 'cool',
        fan: 'auto',
        swing: false,
      },
    });
  };

  const handleApplyToExistingAppliance = async () => {
    if (
      !activeNodeId ||
      !activeMatchedProfile ||
      !existingPrimaryAppliance ||
      !onApplyDynamicProtocol
    ) {
      return;
    }
    setIsApplyingExisting(true);
    try {
      const res = await onApplyDynamicProtocol({
        esp32Id: activeNodeId,
        applianceId: existingPrimaryAppliance.id,
        protocol: activeMatchedProfile.protocol,
        brand: activeMatchedProfile.brand,
        bits: activeMatchedProfile.bits,
        state: {
          power: lastTestedPower,
          temp: 24,
          mode: 'cool',
          fan: 'auto',
          swing: false,
        },
      });
      if (res.ok) {
        setBaselineTopCodeId(topNodeCode?.id || '');
        onAddRemoteOpenChange(false);
      }
    } finally {
      setIsApplyingExisting(false);
    }
  };

  const hasDhtReading = Boolean(
    primaryHub && (primaryHub.temperature > 0 || primaryHub.humidity > 0)
  );

  return (
    <div className="space-y-5">
      {/* 1. TOP BAR: TITLE + TAMBAH REMOTE CTA */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-50">
            Remote AC
          </h1>
          <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5 flex flex-wrap items-center gap-1.5">
            <span>{appliances.length} Remote tersimpan</span>
            {primaryHub && (
              <>
                <span aria-hidden="true">·</span>
                <span>{formatFriendlyDeviceName(primaryHub.name)}</span>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    primaryHubOnline
                      ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                      : 'font-semibold text-rose-600 dark:text-rose-400'
                  }
                >
                  {primaryHubOnline ? 'Online' : `Terputus (${primaryLastSeen})`}
                </span>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {esp32Nodes.length > 1 && (
            <select
              aria-label="Pilih Perangkat"
              value={activeNodeId}
              onChange={(e) => setSelectedEsp32Id(e.target.value)}
              className="h-10 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 text-xs font-semibold text-slate-800 dark:text-zinc-200"
            >
              {esp32Nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {formatFriendlyDeviceName(n.name)}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={async () => {
              setIsRefreshingHeader(true);
              try {
                await onRefreshSync();
              } finally {
                setIsRefreshingHeader(false);
              }
            }}
            aria-label="Segarkan sensor dan status remote"
            className="h-10 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-slate-100 dark:hover:bg-zinc-800 px-3 text-xs font-semibold text-slate-700 dark:text-zinc-200 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-sky-500 ${
                isRefreshingHeader ? 'animate-spin' : ''
              }`}
            />
            <span className="hidden sm:inline">Segarkan</span>
          </button>

          <button
            type="button"
            onClick={handleOpenAddRemote}
            className="h-10 inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-white px-4 text-xs sm:text-sm font-bold shadow-xs transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Tambah Remote</span>
          </button>
        </div>
      </div>

      {/* 2. DHT22 LIVE SUHU & KELEMBAPAN HEADER CARD */}
      <section
        aria-label="Sensor Suhu dan Kelembapan Ruangan"
        className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-4 sm:p-5 shadow-xs"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="grid grid-cols-2 gap-4 sm:gap-8 flex-1">
            {/* Suhu Ruangan DHT22 */}
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                <Thermometer className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                  Suhu Ruangan (DHT22)
                </p>
                <p
                  data-testid="remote-dht-temp"
                  className="text-2xl sm:text-3xl font-bold tracking-tight font-mono tabular-nums text-slate-900 dark:text-zinc-50"
                >
                  {hasDhtReading && primaryHub
                    ? `${primaryHub.temperature.toFixed(1)}°C`
                    : '--°C'}
                </p>
              </div>
            </div>

            {/* Kelembapan DHT22 */}
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-teal-500/10 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
                <Droplets className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                  Kelembapan (DHT22)
                </p>
                <p
                  data-testid="remote-dht-humidity"
                  className="text-2xl sm:text-3xl font-bold tracking-tight font-mono tabular-nums text-slate-900 dark:text-zinc-50"
                >
                  {hasDhtReading && primaryHub
                    ? `${Math.round(primaryHub.humidity)}%`
                    : '--%'}
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-3 pt-3 sm:pt-0 border-t sm:border-t-0 sm:border-l border-slate-100 dark:border-zinc-800 sm:pl-6 shrink-0">
            <div className="text-xs text-slate-500 dark:text-zinc-400 space-y-0.5">
              <p className="font-semibold text-slate-700 dark:text-zinc-200 flex items-center gap-1.5">
                {primaryHubOnline ? (
                  <Wifi className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <WifiOff className="w-3.5 h-3.5 text-rose-500" />
                )}
                <span>
                  {primaryHub
                    ? primaryHubOnline
                      ? 'Sensor Aktif'
                      : 'Perangkat Terputus'
                    : 'Belum Ada Perangkat'}
                </span>
              </p>
              <p className="text-[11px]">
                {primaryHub
                  ? `Update ${primaryLastSeen}`
                  : 'Tambahkan perangkat di Devices'}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 3. MULTI-REMOTE CARDS GRID (1 Card = 1 Remote AC Mandiri) */}
      {appliances.length === 0 ? (
        <section className="rounded-3xl border border-dashed border-slate-300 dark:border-zinc-800 bg-white dark:bg-zinc-900/70 p-8 sm:p-10 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-sky-500/10 text-sky-500 flex items-center justify-center mx-auto">
            <Radio className="w-6 h-6" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-zinc-100">
              Belum Ada Remote AC Tersimpan
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-zinc-400 leading-relaxed">
              Klik Tambah Remote untuk memindai sinyal remote AC Anda, uji respon AC, lalu simpan sebagai kartu remote.
            </p>
          </div>
          <button
            type="button"
            onClick={handleOpenAddRemote}
            className="h-11 inline-flex items-center justify-center gap-2 rounded-2xl bg-sky-500 hover:bg-sky-400 text-white px-5 text-sm font-bold shadow-xs transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>Tambah Remote</span>
          </button>
        </section>
      ) : (
        <section
          aria-label="Daftar Kartu Remote AC"
          className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-stretch"
        >
          {appliances.map((ac, index) => {
            const parentHub = esp32Nodes.find((e) => e.id === ac.esp32Id);
            const isOnline = parentHub
              ? isEsp32Online(parentHub.lastSeen, nowMs)
              : false;
            const lastSeenLabel = parentHub
              ? formatLastSeenLabel(parentHub.lastSeen, nowMs)
              : '-';
            const { power, temp, mode, fan, swing } = ac.state;
            const displayTemp = clampTemperature(temp);
            const isCardBusy = Boolean(pendingApplianceActions[ac.id]);
            const isSelectedCard = selectedApplianceId === ac.id;
            const cardSync = syncByAppId[ac.id];
            const isWaitingCard =
              cardSync?.status === 'sending' ||
              (isSelectedCard && syncState.status === 'sending' && isCardBusy);
            const quickPowerDisabled =
              !isOnline || isCardBusy || isWaitingCard;
            const cardDraft = getDraftForAppliance(ac);
            const hasUnsentCardDraft = hasAcDraftChanged(ac.state, cardDraft);

            const modeLabel =
              mode === 'cool'
                ? 'Cool'
                : mode === 'dry'
                ? 'Dry'
                : mode === 'fan'
                ? 'Fan'
                : 'Auto';

            const fanLabel =
              fan === 'med'
                ? 'Med'
                : fan.charAt(0).toUpperCase() + fan.slice(1);

            return (
              <article
                key={ac.id}
                data-remote-id={ac.id}
                className={`rounded-3xl border bg-white dark:bg-zinc-900/90 p-5 flex flex-col justify-between gap-4 shadow-xs transition-colors ${
                  popupApplianceId === ac.id || isSelectedCard
                    ? 'border-sky-500/60 dark:border-sky-500/50'
                    : 'border-slate-200/80 dark:border-zinc-800/80 hover:border-sky-400/60 dark:hover:border-sky-500/40'
                }`}
              >
                {/* Card Header: Name, Unique Remote Badge, Quick Power */}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="inline-flex items-center justify-center rounded-md bg-slate-100 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] font-mono font-bold text-slate-600 dark:text-zinc-300 shrink-0">
                        #{index + 1}
                      </span>
                      <h2 className="text-base font-bold text-slate-900 dark:text-zinc-50 truncate">
                        {ac.name}
                      </h2>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5 truncate">
                      <span>{ac.brand}</span>
                      <span aria-hidden="true" className="mx-1">
                        ·
                      </span>
                      <span className="font-mono">{ac.protocol}</span>
                      <span aria-hidden="true" className="mx-1">
                        ·
                      </span>
                      <span
                        className={
                          isOnline
                            ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                            : 'text-rose-600 dark:text-rose-400 font-medium'
                        }
                      >
                        {isOnline ? 'Online' : 'Offline'}
                      </span>
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={quickPowerDisabled}
                    onClick={() =>
                      void onDispatchStateChange(
                        ac.id,
                        { power: !power },
                        'Web'
                      )
                    }
                    aria-label={
                      power ? `Matikan ${ac.name}` : `Nyalakan ${ac.name}`
                    }
                    className={`h-9 min-w-[78px] inline-flex items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                      isCardBusy
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30'
                        : power
                        ? 'bg-emerald-500 hover:bg-emerald-400 text-zinc-950 shadow-xs'
                        : 'bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200'
                    }`}
                  >
                    {isCardBusy ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>ESP...</span>
                      </>
                    ) : (
                      <>
                        <Power className="w-3.5 h-3.5" />
                        <span>{power ? 'ON' : 'OFF'}</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Clickable Summary Body -> Opens Pop-up Remote */}
                <button
                  type="button"
                  onClick={() => openRemotePopup(ac)}
                  aria-label={`Buka remote ${ac.name}`}
                  className="w-full text-left rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/75 dark:bg-zinc-950/70 hover:border-sky-500/50 hover:bg-sky-500/5 p-3.5 flex items-center justify-between gap-3 transition-colors group"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p
                      className={`text-2xl font-bold tracking-tight font-mono tabular-nums ${
                        power
                          ? 'text-slate-900 dark:text-zinc-50'
                          : 'text-slate-400 dark:text-zinc-500'
                      }`}
                    >
                      {power ? `${displayTemp}°C` : 'OFF'}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                      {power
                        ? `Mode ${modeLabel} · Kipas ${fanLabel}${
                            swing ? ' · Swing ON' : ''
                          }`
                        : `Standby · Terakhir ${displayTemp}°C (${modeLabel})`}
                    </p>
                    {hasUnsentCardDraft && (
                      <p className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 truncate">
                        Draft siap kirim: {formatAcDraftSummary(cardDraft)}
                      </p>
                    )}
                  </div>

                  <span className="inline-flex items-center gap-1 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 group-hover:border-sky-500/50 px-3 py-2 text-xs font-bold text-sky-600 dark:text-sky-400 shrink-0 transition-colors">
                    <span>Buka Remote</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </span>
                </button>

                {/* Card Footer: Per-Remote Sync & Offline Status */}
                <div className="pt-2 border-t border-slate-100 dark:border-zinc-800/80 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-zinc-400">
                  {isCardBusy ? (
                    <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-semibold truncate">
                      <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                      <span>{pendingApplianceActions[ac.id]}</span>
                    </span>
                  ) : !isOnline ? (
                    <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400 font-medium truncate">
                      <WifiOff className="w-3 h-3 shrink-0" />
                      <span>Perangkat terputus ({lastSeenLabel})</span>
                    </span>
                  ) : cardSync?.status === 'confirmed' ? (
                    <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium truncate">
                      <CheckCircle2 className="w-3 h-3 shrink-0" />
                      <span>
                        Terkirim{' '}
                        {cardSync.latencyMs ? `(${cardSync.latencyMs}ms)` : ''}
                      </span>
                    </span>
                  ) : cardSync?.status === 'timeout_error' ? (
                    <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400 font-medium truncate">
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      <span>{cardSync.message}</span>
                    </span>
                  ) : (
                    <span className="truncate">
                      Terakhir: {ac.lastSource} · {lastSeenLabel}
                    </span>
                  )}

                  {!isOnline && (
                    <button
                      type="button"
                      onClick={() => void onRefreshSync()}
                      className="text-sky-600 dark:text-sky-400 font-semibold hover:underline shrink-0"
                    >
                      Cek Ulang
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* 3B. PER-REMOTE POP-UP MODAL (SLIDE / ADJUST DRAFT -> KIRIM KE AC) */}
      <AnimatePresence>
        {popupAppliance &&
          draftState &&
          (() => {
            const parentHub = esp32Nodes.find(
              (e) => e.id === popupAppliance.esp32Id
            );
            const isOnline = parentHub
              ? isEsp32Online(parentHub.lastSeen, nowMs)
              : false;
            const lastSeenLabel = parentHub
              ? formatLastSeenLabel(parentHub.lastSeen, nowMs)
              : '-';
            const isCardBusy = Boolean(
              pendingApplianceActions[popupAppliance.id]
            );
            const isSendingNow =
              sendingPopupAppId === popupAppliance.id || isCardBusy;
            const draftTemp = clampTemperature(draftState.temp);
            const isDraftDirty = hasAcDraftChanged(
              popupAppliance.state,
              draftState
            );

            const modeAccent = {
              cool: {
                label: 'Cool',
                text: 'text-sky-600 dark:text-sky-400',
              },
              dry: {
                label: 'Dry',
                text: 'text-amber-600 dark:text-amber-400',
              },
              fan: {
                label: 'Fan',
                text: 'text-teal-600 dark:text-teal-400',
              },
              auto: {
                label: 'Auto',
                text: 'text-indigo-600 dark:text-indigo-400',
              },
            }[draftState.mode];

            const handleSendDraftToAc = async () => {
              if (!isOnline || isSendingNow) return;
              const targetId = popupAppliance.id;
              setSendingPopupAppId(targetId);
              try {
                const ok = await onDispatchStateChange(
                  targetId,
                  {
                    power: draftState.power,
                    temp: draftTemp,
                    mode: draftState.mode,
                    fan: draftState.fan,
                    swing: draftState.swing,
                  },
                  'Web'
                );
                if (ok !== false) {
                  clearDraftForAppliance(targetId);
                }
              } finally {
                setSendingPopupAppId((prev) =>
                  prev === targetId ? null : prev
                );
              }
            };

            return (
              <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="modal-remote-control-title"
                onClick={closeRemotePopup}
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto"
              >
                <motion.div
                  initial={{ opacity: 0, scale: 0.97, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.97, y: 8 }}
                  transition={{ duration: 0.16 }}
                  onClick={(e) => e.stopPropagation()}
                  className="w-full max-w-md rounded-3xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 sm:p-6 shadow-2xl space-y-4 my-auto"
                >
                  {/* Pop-up Header */}
                  <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100 dark:border-zinc-800">
                    <div className="min-w-0">
                      <h2
                        id="modal-remote-control-title"
                        className="text-lg font-bold text-slate-900 dark:text-zinc-50 truncate"
                      >
                        {popupAppliance.name}
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span>{popupAppliance.brand}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">
                          {popupAppliance.protocol}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            isOnline
                              ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                              : 'text-rose-600 dark:text-rose-400 font-semibold'
                          }
                        >
                          {isOnline ? 'Online' : `Offline (${lastSeenLabel})`}
                        </span>
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          updateDraftForAppliance(popupAppliance, (prev) => ({
                            ...prev,
                            power: !prev.power,
                          }))
                        }
                        aria-label={
                          draftState.power
                            ? `Siapkan matikan ${popupAppliance.name}`
                            : `Siapkan nyalakan ${popupAppliance.name}`
                        }
                        className={`h-9 min-w-[76px] inline-flex items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold transition-colors whitespace-nowrap ${
                          draftState.power
                            ? 'bg-emerald-500 hover:bg-emerald-400 text-zinc-950 shadow-xs'
                            : 'bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200'
                        }`}
                      >
                        <Power className="w-3.5 h-3.5" />
                        <span>{draftState.power ? 'ON' : 'OFF'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={closeRemotePopup}
                        aria-label={`Tutup remote ${popupAppliance.name}`}
                        className="w-9 h-9 rounded-xl border border-slate-200 dark:border-zinc-800 flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Temperature Display & Direct Smooth Slider (No auto-execute) */}
                  <div className="py-3 border-b border-slate-100 dark:border-zinc-800/80 space-y-3">
                    <div className="flex items-center justify-between gap-3">
                      <button
                        type="button"
                        aria-label={`Turunkan suhu ${popupAppliance.name}`}
                        disabled={draftTemp <= MIN_AC_TEMP}
                        onClick={() =>
                          updateDraftForAppliance(popupAppliance, (prev) => ({
                            ...prev,
                            power: true,
                            temp: clampTemperature(prev.temp - 1),
                          }))
                        }
                        className="w-11 h-11 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 flex items-center justify-center text-slate-800 dark:text-zinc-100 hover:border-sky-500/50 disabled:opacity-40 transition-colors shrink-0"
                      >
                        <Minus className="w-4 h-4" />
                      </button>

                      <div className="text-center min-w-0">
                        <span
                          className={`block text-xs font-semibold ${
                            draftState.power
                              ? modeAccent.text
                              : 'text-slate-400 dark:text-zinc-500'
                          }`}
                        >
                          {draftState.power
                            ? `Mode ${modeAccent.label}`
                            : `Standby (Mode ${modeAccent.label})`}
                        </span>
                        <span
                          data-testid="popup-draft-temp"
                          className={`text-4xl font-bold tracking-tight font-mono tabular-nums ${
                            draftState.power
                              ? 'text-slate-900 dark:text-zinc-50'
                              : 'text-slate-400 dark:text-zinc-500'
                          }`}
                        >
                          {draftTemp}°C
                        </span>
                      </div>

                      <button
                        type="button"
                        aria-label={`Naikkan suhu ${popupAppliance.name}`}
                        disabled={draftTemp >= MAX_AC_TEMP}
                        onClick={() =>
                          updateDraftForAppliance(popupAppliance, (prev) => ({
                            ...prev,
                            power: true,
                            temp: clampTemperature(prev.temp + 1),
                          }))
                        }
                        className="w-11 h-11 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 flex items-center justify-center text-slate-800 dark:text-zinc-100 hover:border-sky-500/50 disabled:opacity-40 transition-colors shrink-0"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <span className="text-[11px] font-mono tabular-nums text-slate-400">
                        {MIN_AC_TEMP}°
                      </span>
                      <input
                        type="range"
                        aria-label={`Geser suhu ${popupAppliance.name}`}
                        min={MIN_AC_TEMP}
                        max={MAX_AC_TEMP}
                        step={1}
                        value={draftTemp}
                        onChange={(e) => {
                          const nextVal = clampTemperature(
                            Number(e.target.value)
                          );
                          updateDraftForAppliance(popupAppliance, (prev) => ({
                            ...prev,
                            power: true,
                            temp: nextVal,
                          }));
                        }}
                        className="w-full h-2 accent-sky-500 cursor-pointer"
                      />
                      <span className="text-[11px] font-mono tabular-nums text-slate-400">
                        {MAX_AC_TEMP}°
                      </span>
                    </div>
                  </div>

                  {/* Mode + Fan + Swing Staging */}
                  <div className="space-y-3">
                    {/* Mode AC */}
                    <div className="space-y-1.5">
                      <span className="block text-xs font-semibold text-slate-600 dark:text-zinc-400">
                        Mode
                      </span>
                      <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-zinc-950 border border-slate-200/70 dark:border-zinc-800">
                        {(
                          [
                            { id: 'cool', label: 'Cool', icon: Snowflake },
                            { id: 'dry', label: 'Dry', icon: Droplets },
                            { id: 'fan', label: 'Fan', icon: Fan },
                            { id: 'auto', label: 'Auto', icon: Sparkles },
                          ] as {
                            id: ACMode;
                            label: string;
                            icon: React.ComponentType<{ className?: string }>;
                          }[]
                        ).map((item) => {
                          const Icon = item.icon;
                          const active = draftState.mode === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() =>
                                updateDraftForAppliance(
                                  popupAppliance,
                                  (prev) => ({
                                    ...prev,
                                    power: true,
                                    mode: item.id,
                                  })
                                )
                              }
                              className={`h-9 flex items-center justify-center gap-1 rounded-lg px-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                                active
                                  ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-50 shadow-2xs border border-slate-200/80 dark:border-zinc-700'
                                  : 'text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
                              }`}
                            >
                              <Icon className="w-3.5 h-3.5" />
                              <span>{item.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Fan Speed */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-600 dark:text-zinc-400 flex items-center gap-1.5">
                          <Wind className="w-3.5 h-3.5 text-sky-500" />
                          <span>Kipas</span>
                        </span>
                        <span className="font-mono text-[11px] uppercase text-slate-500 dark:text-zinc-400">
                          {draftState.fan === 'med' ? 'MEDIUM' : draftState.fan}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {(
                          [
                            { id: 'auto', label: 'Auto' },
                            { id: 'low', label: 'Low' },
                            { id: 'med', label: 'Med' },
                            { id: 'high', label: 'High' },
                          ] as { id: FanSpeed; label: string }[]
                        ).map((item) => {
                          const active = draftState.fan === item.id;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() =>
                                updateDraftForAppliance(
                                  popupAppliance,
                                  (prev) => ({
                                    ...prev,
                                    power: true,
                                    fan: item.id,
                                  })
                                )
                              }
                              className={`h-9 rounded-xl px-2 text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                                active
                                  ? 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-400'
                                  : 'border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 text-slate-600 dark:text-zinc-400'
                              }`}
                            >
                              {item.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Swing */}
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          updateDraftForAppliance(popupAppliance, (prev) => ({
                            ...prev,
                            power: true,
                            swing: !prev.swing,
                          }))
                        }
                        className={`h-9 w-full inline-flex items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold border transition-colors whitespace-nowrap ${
                          draftState.swing
                            ? 'border-sky-500 bg-sky-500 text-white'
                            : 'border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 text-slate-600 dark:text-zinc-300'
                        }`}
                      >
                        <ArrowUpDown className="w-3.5 h-3.5" />
                        <span>Swing: {draftState.swing ? 'ON' : 'OFF'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Staged Preview & Explicit Send Footer */}
                  <div className="pt-3 border-t border-slate-100 dark:border-zinc-800 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span
                        data-testid="popup-draft-summary"
                        className={`font-medium truncate ${
                          isDraftDirty
                            ? 'text-amber-600 dark:text-amber-400 font-semibold'
                            : 'text-slate-500 dark:text-zinc-400'
                        }`}
                      >
                        {isDraftDirty
                          ? `Siap kirim: ${formatAcDraftSummary(draftState)}`
                          : `Aktif: ${formatAcDraftSummary(draftState)}`}
                      </span>
                      {!isOnline && (
                        <button
                          type="button"
                          onClick={() => void onRefreshSync()}
                          className="text-sky-600 dark:text-sky-400 font-semibold hover:underline shrink-0"
                        >
                          Cek Ulang
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {isDraftDirty && (
                        <button
                          type="button"
                          disabled={isSendingNow}
                          onClick={() =>
                            clearDraftForAppliance(popupAppliance.id)
                          }
                          aria-label="Reset perubahan remote"
                          className="h-11 inline-flex items-center justify-center gap-1.5 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:bg-slate-100 dark:hover:bg-zinc-800 px-3.5 text-xs font-bold text-slate-700 dark:text-zinc-200 disabled:opacity-45 shrink-0"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Reset</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={!isOnline || isSendingNow}
                        onClick={() => void handleSendDraftToAc()}
                        className={`h-11 flex-1 inline-flex items-center justify-center gap-2 rounded-2xl px-4 text-xs sm:text-sm font-bold transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
                          isDraftDirty
                            ? 'bg-emerald-500 hover:bg-emerald-400 text-zinc-950 shadow-xs'
                            : 'bg-sky-500 hover:bg-sky-400 text-white shadow-xs'
                        }`}
                      >
                        {isSendingNow ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Mengirim ke AC...</span>
                          </>
                        ) : (
                          <>
                            <Send className="w-4 h-4" />
                            <span>
                              {isDraftDirty
                                ? 'Kirim ke AC'
                                : 'Kirim Ulang ke AC'}
                            </span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </motion.div>
              </div>
            );
          })()}
      </AnimatePresence>

      {/* 4. INTEGRATED TAMBAH REMOTE MODAL (SCAN -> TERDETEKSI -> TES RESPON -> NAMA & SIMPAN) */}
      <AnimatePresence>
        {isAddRemoteOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-add-remote-title"
            onClick={handleCloseAddRemote}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.16 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-xl rounded-3xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 sm:p-6 shadow-2xl space-y-5 my-auto"
            >
              {/* Modal Header */}
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100 dark:border-zinc-800">
                <div>
                  <h2
                    id="modal-add-remote-title"
                    className="text-lg font-bold text-slate-900 dark:text-zinc-50"
                  >
                    {effectiveAddStep === 'scan'
                      ? 'Tambah Remote AC'
                      : 'Sinyal Terdeteksi — Uji & Simpan'}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span>
                      {primaryHub
                        ? formatFriendlyDeviceName(primaryHub.name)
                        : 'Belum Ada Perangkat'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        primaryHubOnline
                          ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                          : 'text-rose-600 dark:text-rose-400 font-semibold'
                      }
                    >
                      {primaryHubOnline ? 'Online' : 'Offline'}
                    </span>
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleCloseAddRemote}
                  aria-label="Tutup jendela tambah remote"
                  className="w-9 h-9 rounded-xl border border-slate-200 dark:border-zinc-800 flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200 shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {effectiveAddStep === 'scan' ? (
                /* STEP 1: SCANNING REMOTE */
                <div className="py-3 flex flex-col items-center text-center space-y-4">
                  <div className="relative w-24 h-24 flex items-center justify-center">
                    {effectiveIsListening ? (
                      <>
                        <div className="absolute inset-1 rounded-full border border-dashed border-emerald-500/40" />
                        <motion.div
                          animate={{ rotate: 360 }}
                          transition={{
                            duration: 2.8,
                            repeat: Infinity,
                            ease: 'linear',
                          }}
                          className="absolute inset-2 rounded-full bg-conic from-emerald-500/30 via-emerald-500/5 to-transparent"
                        />
                      </>
                    ) : (
                      <div
                        className={`absolute inset-2 rounded-full border ${
                          primaryHubOnline
                            ? 'border-sky-500/25 bg-sky-500/5'
                            : 'border-rose-500/25 bg-rose-500/5'
                        }`}
                      />
                    )}
                    <div
                      className={`relative z-10 w-12 h-12 rounded-full flex items-center justify-center ${
                        !primaryHubOnline
                          ? 'bg-rose-500/15 text-rose-500'
                          : effectiveIsListening
                          ? 'bg-emerald-500 text-zinc-950'
                          : 'bg-sky-500 text-white'
                      }`}
                    >
                      {primaryHubOnline ? (
                        <Radio className="w-5 h-5" />
                      ) : (
                        <WifiOff className="w-5 h-5" />
                      )}
                    </div>
                  </div>

                  <div className="space-y-1 max-w-sm">
                    <h3 className="text-base font-bold text-slate-900 dark:text-zinc-100">
                      {!primaryHubOnline
                        ? 'Perangkat ESP8266 Sedang Offline'
                        : effectiveIsListening
                        ? `Memindai Sinyal Remote (${scanSecondsLeft}s)`
                        : 'Arahkan Remote ke Sensor lalu Tekan Tombol'}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-zinc-400">
                      {effectiveIsListening
                        ? 'Tekan tombol Power pada remote AC Anda. Halaman akan otomatis lanjut ke hasil deteksi.'
                        : 'Klik Mulai Scan, lalu tekan tombol apa saja di remote fisik AC Anda.'}
                    </p>
                  </div>

                  <div className="w-full flex flex-col sm:flex-row items-center gap-2.5 pt-1">
                    {!effectiveIsListening ? (
                      <button
                        type="button"
                        disabled={
                          !activeNodeId || !primaryHubOnline || isActivatingLearn
                        }
                        onClick={() => void handleStartRemoteScan()}
                        className="w-full sm:flex-1 h-11 inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs sm:text-sm font-bold disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                      >
                        {isActivatingLearn ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Menunggu ESP...</span>
                          </>
                        ) : (
                          <>
                            <Radio className="w-4 h-4" />
                            <span>Mulai Scan</span>
                          </>
                        )}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isStoppingLearn}
                        onClick={() => void handleStopRemoteScan()}
                        className="w-full sm:flex-1 h-11 inline-flex items-center justify-center gap-2 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white text-xs sm:text-sm font-bold disabled:opacity-45 transition-colors"
                      >
                        {isStoppingLearn ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>Menghentikan...</span>
                          </>
                        ) : (
                          <>
                            <Square className="w-4 h-4" />
                            <span>Hentikan Scan ({scanSecondsLeft}s)</span>
                          </>
                        )}
                      </button>
                    )}

                    {nodeLearnedCodes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsListeningIr(false);
                          setBaselineTopCodeId(topNodeCode?.id || '');
                          setAddStep('detected');
                        }}
                        className="w-full sm:w-auto h-11 inline-flex items-center justify-center gap-1.5 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:border-sky-500/40 px-4 text-xs font-bold text-slate-700 dark:text-zinc-200 transition-colors whitespace-nowrap"
                      >
                        <span>Sinyal Terdeteksi ({nodeLearnedCodes.length})</span>
                        <ArrowRight className="w-3.5 h-3.5 text-sky-500" />
                      </button>
                    )}
                  </div>

                  {learnFeedback && (
                    <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                      {learnFeedback}
                    </p>
                  )}
                </div>
              ) : (
                /* STEP 2: DETECTED SIGNAL -> TEST RESPONSE -> NAME & SAVE */
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setIsListeningIr(false);
                        setBaselineTopCodeId(topNodeCode?.id || '');
                        setAddStep('scan');
                      }}
                      className="h-8 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:bg-slate-100 dark:hover:bg-zinc-800 px-3 text-xs font-bold text-slate-700 dark:text-zinc-200"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 text-sky-500" />
                      <span>Scan Ulang</span>
                    </button>

                    <span className="text-xs text-slate-500 dark:text-zinc-400">
                      {nodeLearnedCodes.length} sinyal ditemukan
                    </span>
                  </div>

                  {/* Detected Signals List with Inline Tes ON / Tes OFF */}
                  <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                    {nodeLearnedCodes.map((item) => {
                      const matched = matchCapturedProtocolToProfile(
                        item.protocol,
                        item.bits,
                        item.rawHex
                      );
                      const isSelected = activeCapture?.id === item.id;
                      const isTestingOn = testingActionKey === `${item.id}:on`;
                      const isTestingOff =
                        testingActionKey === `${item.id}:off`;
                      const isConfirmingDelete =
                        confirmDeleteCodeId === item.id;
                      const isTestedOk = Boolean(testedSuccessCodeIds[item.id]);

                      return (
                        <div
                          key={item.id}
                          onClick={() => {
                            setBaselineTopCodeId(topNodeCode?.id || '');
                            setSelectedCodeId(item.id);
                            setCustomApplianceName(
                              suggestUniqueRemoteName(
                                `AC ${matched.brand}`,
                                appliances.map((a) => a.name)
                              )
                            );
                            setNameError('');
                          }}
                          className={`rounded-2xl border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 cursor-pointer transition-colors ${
                            isSelected
                              ? 'border-sky-500 bg-sky-500/5'
                              : 'border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/70'
                          }`}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-xs font-bold text-slate-900 dark:text-zinc-100 flex flex-wrap items-center gap-1.5">
                              <span>{matched.brand}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-sky-600 dark:text-sky-400">
                                {matched.protocol} ({matched.bits}-bit)
                              </span>
                              {isTestedOk && (
                                <span className="text-emerald-600 dark:text-emerald-400">
                                  · Teruji
                                </span>
                              )}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500 dark:text-zinc-400 truncate">
                              {item.rawHex
                                ? `HEX: ${item.rawHex}`
                                : formatLastSeenLabel(item.createdAt, nowMs)}
                            </p>
                          </div>

                          <div
                            className="flex flex-wrap items-center gap-1.5 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {isConfirmingDelete ? (
                              <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-xs">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleConfirmDeleteSignal(item)
                                  }
                                  className="h-7 rounded-lg bg-rose-600 text-white px-2 font-bold"
                                >
                                  Hapus
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteCodeId(null)}
                                  className="h-7 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2"
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={
                                    !activeNodeId ||
                                    !primaryHubOnline ||
                                    Boolean(testingActionKey)
                                  }
                                  onClick={() =>
                                    void handleQuickTestPower(item, true)
                                  }
                                  className="h-8 inline-flex items-center gap-1 rounded-xl border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 px-2.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 disabled:opacity-45"
                                >
                                  {isTestingOn ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Power className="w-3.5 h-3.5" />
                                  )}
                                  <span>Tes ON</span>
                                </button>

                                <button
                                  type="button"
                                  disabled={
                                    !activeNodeId ||
                                    !primaryHubOnline ||
                                    Boolean(testingActionKey)
                                  }
                                  onClick={() =>
                                    void handleQuickTestPower(item, false)
                                  }
                                  className="h-8 inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-rose-500/40 px-2.5 text-xs font-bold text-slate-700 dark:text-zinc-200 disabled:opacity-45"
                                >
                                  {isTestingOff ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <PowerOff className="w-3.5 h-3.5" />
                                  )}
                                  <span>Tes OFF</span>
                                </button>

                                <button
                                  type="button"
                                  aria-label={`Hapus sinyal ${matched.brand}`}
                                  onClick={() => setConfirmDeleteCodeId(item.id)}
                                  className="h-8 w-8 inline-flex items-center justify-center rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {controlFeedback && (
                    <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                      {controlFeedback}
                    </p>
                  )}

                  {/* Save Form directly after Testing */}
                  {activeMatchedProfile && (
                    <form
                      onSubmit={handleSaveNewRemote}
                      className="pt-3 border-t border-slate-100 dark:border-zinc-800 space-y-3"
                    >
                      <div className="space-y-1.5">
                        <label
                          htmlFor="input-remote-name-modal"
                          className="block text-xs font-bold text-slate-700 dark:text-zinc-300"
                        >
                          Nama Remote ({activeMatchedProfile.brand} ·{' '}
                          {activeMatchedProfile.protocol})
                        </label>
                        <input
                          id="input-remote-name-modal"
                          type="text"
                          value={applianceName}
                          onChange={(e) => {
                            setCustomApplianceName(e.target.value);
                            setNameError('');
                          }}
                          placeholder="Contoh: AC Kamar Utama"
                          className="w-full h-11 rounded-xl border border-slate-300 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 px-3.5 text-sm text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
                        />
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {ROOM_NAME_PRESETS.map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => {
                                setCustomApplianceName(preset);
                                setNameError('');
                              }}
                              className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100/80 dark:bg-zinc-800/70 hover:border-sky-500/40 px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:text-zinc-300"
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                        {nameError && (
                          <p className="text-xs text-rose-500 font-medium">
                            {nameError}
                          </p>
                        )}
                      </div>

                      {samePinCollision && (
                        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 flex items-center gap-2 text-xs text-sky-800 dark:text-sky-200">
                          <Sparkles className="w-4 h-4 text-sky-500 shrink-0" />
                          <span>
                            Satu perangkat dengan{' '}
                            <strong>{samePinCollision.name}</strong> — remote
                            baru tetap disimpan unik dengan kontrol terpisah.
                          </span>
                        </div>
                      )}

                      <div className="flex flex-col sm:flex-row items-center gap-2 pt-1">
                        <button
                          type="submit"
                          className="w-full sm:flex-1 h-11 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs sm:text-sm font-bold transition-colors"
                        >
                          Simpan Remote
                        </button>
                        {existingPrimaryAppliance && onApplyDynamicProtocol && (
                          <button
                            type="button"
                            disabled={!activeNodeId || isApplyingExisting}
                            onClick={() => void handleApplyToExistingAppliance()}
                            className="w-full sm:w-auto h-11 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:border-sky-500/50 px-4 text-xs font-bold text-slate-700 dark:text-zinc-200 disabled:opacity-45 whitespace-nowrap"
                          >
                            {isApplyingExisting
                              ? 'Memperbarui...'
                              : `Perbarui ${existingPrimaryAppliance.name}`}
                          </button>
                        )}
                      </div>
                    </form>
                  )}
                </div>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
