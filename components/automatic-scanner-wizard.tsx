'use client';

import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import {
  Radio,
  CheckCircle2,
  Power,
  AlertTriangle,
  Loader2,
  RefreshCw,
  Wifi,
  WifiOff,
  Clock,
  Send,
  Minus,
  Plus,
  Snowflake,
  Droplets,
  Fan,
  Sparkles,
  Wind,
  ArrowUpDown,
  Square,
  Sliders,
} from 'lucide-react';
import {
  isEsp32Online,
  getIrChannelInfo,
  detectSamePinBrandCollision,
  matchCapturedProtocolToProfile,
  formatLastSeenLabel,
  formatTimeHHMMSS,
  formatFriendlyDeviceName,
  formatFriendlyCommandSummary,
  MIN_AC_TEMP,
  MAX_AC_TEMP,
  type ESP32Node,
  type ACAppliance,
  type DeviceCommand,
  type IrTxPin,
  type LearnedIrCode,
  type ACMode,
  type FanSpeed,
  type ACState,
} from '@/lib/iot-engine';

interface AutomaticScannerWizardProps {
  esp32Nodes: ESP32Node[];
  appliances: ACAppliance[];
  commands?: DeviceCommand[];
  learnedIrCodes?: LearnedIrCode[];
  initialEsp32Id?: string;
  nowMs: number;
  onRefreshSync?: () => Promise<void>;
  onTriggerLearnIr?: (esp32Id: string) => Promise<void>;
  onTriggerStopLearnIr?: (esp32Id: string) => Promise<void>;
  onTriggerReplayIr?: (esp32Id: string, rawData?: string) => Promise<void>;
  onTriggerTestIrHardware?: (esp32Id: string) => Promise<void>;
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
  onSaveScannedAppliance: (params: {
    esp32Id: string;
    name: string;
    brand: string;
    protocol: string;
    protocolBits: number;
    irTxPin: IrTxPin;
    tierMethod: string;
    initialState?: ACState;
  }) => void;
}

const ROOM_NAME_PRESETS = [
  'AC Kamar Utama',
  'AC Ruang Tamu',
  'AC Ruang Kerja',
  'AC Kamar Anak',
];

export function AutomaticScannerWizard({
  esp32Nodes,
  appliances,
  commands = [],
  learnedIrCodes = [],
  initialEsp32Id,
  nowMs,
  onRefreshSync,
  onTriggerLearnIr,
  onTriggerStopLearnIr,
  onTriggerReplayIr,
  onSendTestIrSignal,
  onApplyDynamicProtocol,
  onSaveScannedAppliance,
}: AutomaticScannerWizardProps) {
  const onlineNodes = esp32Nodes.filter((n) => isEsp32Online(n.lastSeen, nowMs));
  const [selectedEsp32Id, setSelectedEsp32Id] = useState<string>(
    initialEsp32Id || onlineNodes[0]?.id || esp32Nodes[0]?.id || ''
  );
  const [selectedIrTxPin] = useState<IrTxPin>(23);

  const activeNodeId =
    esp32Nodes.some((n) => n.id === selectedEsp32Id)
      ? selectedEsp32Id
      : onlineNodes[0]?.id || esp32Nodes[0]?.id || '';

  const selectedHub = esp32Nodes.find((n) => n.id === activeNodeId);
  const selectedHubOnline = selectedHub
    ? isEsp32Online(selectedHub.lastSeen, nowMs)
    : false;
  const selectedChannelInfo = getIrChannelInfo(selectedIrTxPin);

  const hubAppliances = appliances.filter((a) => a.esp32Id === activeNodeId);
  const primaryAppliance = hubAppliances[0] || appliances[0] || null;

  const nodeLearnedCodes = learnedIrCodes.filter(
    (code) => !activeNodeId || code.nodeId === activeNodeId
  );

  // Remote Scan 30-second state
  const [isListeningIr, setIsListeningIr] = useState<boolean>(false);
  const [scanBaselineCodeId, setScanBaselineCodeId] = useState<string>(
    nodeLearnedCodes[0]?.id || ''
  );
  const [scanSecondsLeft, setScanSecondsLeft] = useState<number>(0);
  const [isActivatingLearn, setIsActivatingLearn] = useState<boolean>(false);
  const [isStoppingLearn, setIsStoppingLearn] = useState<boolean>(false);
  const [isRefreshingCodes, setIsRefreshingCodes] = useState<boolean>(false);
  const [learnFeedback, setLearnFeedback] = useState<string>('');

  // Selected / Detected Remote Signal State
  const [selectedCodeId, setSelectedCodeId] = useState<string>('');

  // Live AC Control State for the Detected Remote Signal
  const [controlState, setControlState] = useState<ACState>({
    power: true,
    temp: 24,
    mode: 'cool',
    fan: 'auto',
    swing: false,
  });
  const [isSendingSignal, setIsSendingSignal] = useState<boolean>(false);
  const [isReplayingRaw, setIsReplayingRaw] = useState<boolean>(false);
  const [isApplyingExisting, setIsApplyingExisting] = useState<boolean>(false);
  const [controlFeedback, setControlFeedback] = useState<string>('');

  // Save AC Form State
  const [customApplianceName, setCustomApplianceName] = useState<string | null>(
    null
  );
  const [nameError, setNameError] = useState<string>('');

  const topNodeCode = nodeLearnedCodes[0] || learnedIrCodes[0] || null;
  const hasNewCodeDuringScan =
    isListeningIr &&
    Boolean(topNodeCode && topNodeCode.id !== scanBaselineCodeId);
  const effectiveIsListening = isListeningIr && !hasNewCodeDuringScan;

  const activeCapture: LearnedIrCode | null = hasNewCodeDuringScan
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
      ? `AC ${activeMatchedProfile.brand}`
      : '';

  const activePulseCount = activeCapture?.rawData
    ? activeCapture.rawData.split(',').filter(Boolean).length
    : 0;

  // Auto-poll Supabase while on Scanner page (fast 2s during active scan, 3.5s in standby)
  useEffect(() => {
    const pollIntervalMs = effectiveIsListening ? 2000 : 3500;
    const pollTimer = setInterval(() => {
      if (onRefreshSync) {
        void onRefreshSync();
      }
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
  }, [effectiveIsListening, onRefreshSync]);

  const recentScannerCommands = commands
    .filter((c) => !activeNodeId || c.esp32Id === activeNodeId)
    .slice(0, 4);

  const samePinCollision = activeMatchedProfile
    ? detectSamePinBrandCollision(appliances, {
        esp32Id: activeNodeId,
        brand: activeMatchedProfile.brand,
        protocol: activeMatchedProfile.protocol,
        irTxPin: selectedIrTxPin,
      })
    : null;

  // Activate 30s Remote Scan (learn_ir)
  const handleStartRemoteScan = async () => {
    if (!activeNodeId || !onTriggerLearnIr) return;
    setIsActivatingLearn(true);
    setLearnFeedback('Mengaktifkan sensor pemindai remote...');
    try {
      await onTriggerLearnIr(activeNodeId);
      setScanBaselineCodeId(topNodeCode?.id || '');
      setSelectedCodeId('');
      setCustomApplianceName(null);
      setIsListeningIr(true);
      setScanSecondsLeft(30);
      setLearnFeedback(
        'Mode scan aktif (30 detik) · Arahkan remote AC ke perangkat lalu tekan tombol'
      );
    } finally {
      setIsActivatingLearn(false);
    }
  };

  // Stop 30s Remote Scan (stop_learn_ir)
  const handleStopRemoteScan = async () => {
    setIsListeningIr(false);
    setScanSecondsLeft(0);
    if (!activeNodeId || !onTriggerStopLearnIr) {
      setLearnFeedback('Mode scan remote dihentikan.');
      return;
    }
    setIsStoppingLearn(true);
    try {
      await onTriggerStopLearnIr(activeNodeId);
      setLearnFeedback('Mode scan remote dihentikan.');
    } finally {
      setIsStoppingLearn(false);
    }
  };

  const handleRefreshLearnedCodes = async () => {
    if (!onRefreshSync) return;
    setIsRefreshingCodes(true);
    try {
      await onRefreshSync();
    } finally {
      setIsRefreshingCodes(false);
    }
  };

  // Replay captured raw signal (replay_ir)
  const handleReplayCapturedSignal = async (capture?: LearnedIrCode | null) => {
    const target = capture || activeCapture;
    if (!activeNodeId || !onTriggerReplayIr || !target) return;
    setIsReplayingRaw(true);
    setControlFeedback('Memancarkan ulang sinyal asli remote ke AC...');
    try {
      await onTriggerReplayIr(activeNodeId, target.rawData);
      setControlFeedback('Sinyal asli remote berhasil dipancarkan ke AC');
    } finally {
      setIsReplayingRaw(false);
    }
  };

  // Send live AC control command using detected protocol (set_ac)
  const handleDispatchLiveControl = async (
    nextPartial: Partial<ACState>,
    actionLabel: string
  ) => {
    if (!activeNodeId || !activeMatchedProfile || !onSendTestIrSignal) return;
    const nextState: ACState = {
      ...controlState,
      ...nextPartial,
    };
    setControlState(nextState);
    setIsSendingSignal(true);
    setControlFeedback(`Mengirim ${actionLabel}...`);
    try {
      const res = await onSendTestIrSignal({
        esp32Id: activeNodeId,
        brand: activeMatchedProfile.brand,
        protocol: activeMatchedProfile.protocol,
        bits: activeMatchedProfile.bits,
        power: nextState.power,
        temp: nextState.temp,
        mode: nextState.mode,
        fan: nextState.fan,
        swing: nextState.swing,
        label: `Kontrol ${activeMatchedProfile.brand}: ${actionLabel}`,
      });
      setControlFeedback(
        res.ok
          ? `${actionLabel} terkirim ke AC (${nextState.temp}°C · ${nextState.mode.toUpperCase()})`
          : res.error || 'Gagal mengirim perintah ke AC'
      );
    } finally {
      setIsSendingSignal(false);
    }
  };

  const handleSelectCapturedItem = (item: LearnedIrCode) => {
    setIsListeningIr(false);
    setSelectedCodeId(item.id);
    const matched = matchCapturedProtocolToProfile(
      item.protocol,
      item.bits,
      item.rawHex
    );
    setCustomApplianceName(`AC ${matched.brand}`);
    setNameError('');
    setControlFeedback(
      `Sinyal ${matched.brand} dipilih · Siap diuji dan disimpan`
    );
  };

  const handleApplyToExistingAppliance = async () => {
    if (
      !activeNodeId ||
      !activeMatchedProfile ||
      !primaryAppliance ||
      !onApplyDynamicProtocol
    ) {
      return;
    }
    setIsApplyingExisting(true);
    setControlFeedback(`Memperbarui ${primaryAppliance.name}...`);
    try {
      const res = await onApplyDynamicProtocol({
        esp32Id: activeNodeId,
        applianceId: primaryAppliance.id,
        protocol: activeMatchedProfile.protocol,
        brand: activeMatchedProfile.brand,
        bits: activeMatchedProfile.bits,
        state: controlState,
      });
      setControlFeedback(
        res.ok
          ? `Kontrol ${primaryAppliance.name} berhasil diperbarui ke sinyal remote ini`
          : res.error || 'Gagal memperbarui perangkat AC'
      );
    } finally {
      setIsApplyingExisting(false);
    }
  };

  const handleSaveAndBuildController = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeMatchedProfile) return;
    const trimmed = applianceName.trim();
    if (!trimmed) {
      setNameError('Nama AC wajib diisi.');
      return;
    }

    onSaveScannedAppliance({
      esp32Id: activeNodeId,
      name: trimmed,
      brand: activeMatchedProfile.brand,
      protocol: activeMatchedProfile.protocol,
      protocolBits: activeMatchedProfile.bits,
      irTxPin: selectedIrTxPin,
      tierMethod: `Scan Remote (${selectedChannelInfo.shortBadge})`,
      initialState: controlState,
    });
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-50">
            Scan Remote AC
          </h1>
          <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
            Arahkan remote AC ke perangkat, deteksi sinyal otomatis, lalu simpan &amp; kontrol AC Anda
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 px-3 py-1 text-xs font-bold text-emerald-700 dark:text-emerald-400">
          <Radio className="w-3.5 h-3.5" />
          <span>Scan Menggunakan Remote</span>
        </span>
      </div>

      {/* Status Perangkat */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              selectedHubOnline
                ? 'bg-emerald-500/10 text-emerald-500'
                : 'bg-rose-500/10 text-rose-500'
            }`}
          >
            {selectedHubOnline ? (
              <Wifi className="w-4 h-4" />
            ) : (
              <WifiOff className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-zinc-50 truncate">
                {selectedHub
                  ? formatFriendlyDeviceName(selectedHub.name)
                  : 'Belum Ada Perangkat'}
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  selectedHubOnline
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/25'
                }`}
              >
                {selectedHubOnline ? 'Terhubung' : 'Terputus'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5 truncate">
              {selectedHub
                ? [
                    selectedHub.wifiSsid
                      ? `WiFi ${selectedHub.wifiSsid}`
                      : null,
                    `Aktif ${formatLastSeenLabel(selectedHub.lastSeen, nowMs)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : 'Perangkat belum terdaftar'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {esp32Nodes.length > 1 && (
            <select
              aria-label="Pilih Perangkat"
              value={activeNodeId}
              onChange={(e) => setSelectedEsp32Id(e.target.value)}
              className="h-8 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 px-2.5 text-xs font-semibold text-slate-800 dark:text-zinc-200"
            >
              {esp32Nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {formatFriendlyDeviceName(n.name)}
                </option>
              ))}
            </select>
          )}
          {onRefreshSync && (
            <button
              type="button"
              disabled={isRefreshingCodes}
              onClick={() => void handleRefreshLearnedCodes()}
              className="h-8 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:bg-slate-100 dark:hover:bg-zinc-800 px-3 text-xs font-semibold text-slate-700 dark:text-zinc-200 transition-colors"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-sky-500 ${
                  isRefreshingCodes ? 'animate-spin' : ''
                }`}
              />
              <span>Segarkan</span>
            </button>
          )}
        </div>
      </section>

      {/* MAIN GRID: LEFT = PEMINDAI REMOTE (30 DETIK), RIGHT = SINYAL TERDETEKSI -> SIMPAN & BUAT KONTROL */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* LEFT COLUMN (5 COLS): Pemindai Remote & Riwayat Tangkapan */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          {/* Card 1: Pemindai Sinyal Remote (30 Detik) */}
          <section className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-5 sm:p-6 flex flex-col items-center justify-center shadow-sm relative overflow-hidden">
            <div className="relative w-32 h-32 flex items-center justify-center">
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
                  <motion.div
                    animate={{ scale: [0.65, 1.35], opacity: [0.75, 0] }}
                    transition={{
                      duration: 2,
                      repeat: Infinity,
                      ease: 'easeOut',
                    }}
                    className="absolute w-24 h-24 rounded-full border-2 border-emerald-400/60 bg-emerald-500/10"
                  />
                </>
              ) : (
                <div className="absolute w-24 h-24 rounded-full border border-sky-500/25 bg-sky-500/5" />
              )}

              <div
                className={`relative z-10 w-14 h-14 rounded-full flex items-center justify-center shadow-lg ${
                  effectiveIsListening
                    ? 'bg-emerald-500 text-zinc-950 shadow-emerald-500/30'
                    : 'bg-sky-500 text-white shadow-sky-500/30'
                }`}
              >
                <Radio className="w-6 h-6" />
              </div>
            </div>

            <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 px-3 py-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
              <span
                className={`w-2 h-2 rounded-full ${
                  effectiveIsListening ? 'bg-emerald-500 animate-ping' : 'bg-sky-500'
                }`}
              />
              <span>
                {effectiveIsListening
                  ? `Memindai Remote... (${scanSecondsLeft} dtk)`
                  : 'Siap Memindai Remote'}
              </span>
            </div>

            <p className="mt-2 text-sm font-bold text-slate-900 dark:text-zinc-100 text-center">
              {activeMatchedProfile
                ? `Terdeteksi: ${activeMatchedProfile.brand}`
                : 'Arahkan Remote AC ke Perangkat'}
            </p>

            <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
              <span className="rounded-lg bg-slate-100 dark:bg-zinc-800/80 px-2 py-0.5">
                1. Mulai Scan
              </span>
              <span>→</span>
              <span className="rounded-lg bg-slate-100 dark:bg-zinc-800/80 px-2 py-0.5">
                2. Tekan Remote
              </span>
              <span>→</span>
              <span className="rounded-lg bg-slate-100 dark:bg-zinc-800/80 px-2 py-0.5">
                3. Simpan &amp; Kontrol
              </span>
            </div>

            <div className="mt-4 w-full flex items-center gap-2">
              {!effectiveIsListening ? (
                <button
                  type="button"
                  disabled={!activeNodeId || isActivatingLearn}
                  onClick={() => void handleStartRemoteScan()}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs sm:text-sm font-bold disabled:opacity-45 transition-colors shadow-sm shadow-emerald-500/20"
                >
                  {isActivatingLearn ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Radio className="w-4 h-4" />
                  )}
                  <span>Mulai Scan Remote (30 Detik)</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isStoppingLearn}
                  onClick={() => void handleStopRemoteScan()}
                  className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white text-xs sm:text-sm font-bold disabled:opacity-45 transition-colors shadow-sm"
                >
                  {isStoppingLearn ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Square className="w-4 h-4" />
                  )}
                  <span>Hentikan Scan ({scanSecondsLeft}d)</span>
                </button>
              )}
            </div>

            {(hasNewCodeDuringScan || learnFeedback) && (
              <p className="mt-2.5 text-[11px] text-center font-medium text-emerald-700 dark:text-emerald-400">
                {hasNewCodeDuringScan && activeMatchedProfile
                  ? `Sinyal remote ${activeMatchedProfile.brand} terdeteksi! Silakan uji kontrol dan simpan.`
                  : learnFeedback}
              </p>
            )}
          </section>

          {/* Card 2: Daftar Hasil Scan Remote */}
          <section className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-4 sm:p-5 space-y-3 shadow-sm flex-1">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-zinc-50">
                Hasil Scan Remote ({nodeLearnedCodes.length})
              </h2>
              {onRefreshSync && (
                <button
                  type="button"
                  disabled={isRefreshingCodes}
                  onClick={() => void handleRefreshLearnedCodes()}
                  className="h-7 inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 px-2.5 text-[11px] font-semibold text-slate-700 dark:text-zinc-200"
                >
                  <RefreshCw
                    className={`w-3 h-3 text-emerald-500 ${
                      isRefreshingCodes ? 'animate-spin' : ''
                    }`}
                  />
                  <span>Muat Ulang</span>
                </button>
              )}
            </div>

            {nodeLearnedCodes.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-950/60 p-6 text-center space-y-1.5">
                <Radio className="w-5 h-5 text-slate-400 mx-auto" />
                <p className="text-xs font-bold text-slate-700 dark:text-zinc-200">
                  Belum Ada Sinyal Remote
                </p>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  Klik Mulai Scan Remote lalu tekan tombol pada remote AC Anda
                </p>
              </div>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                {nodeLearnedCodes.map((item) => {
                  const matched = matchCapturedProtocolToProfile(
                    item.protocol,
                    item.bits,
                    item.rawHex
                  );
                  const isSelected = activeCapture?.id === item.id;
                  const pulseCount = item.rawData
                    ? item.rawData.split(',').filter(Boolean).length
                    : 0;

                  return (
                    <div
                      key={item.id}
                      onClick={() => handleSelectCapturedItem(item)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectCapturedItem(item);
                        }
                      }}
                      className={`rounded-2xl border p-3 flex items-center justify-between gap-2.5 cursor-pointer transition-all ${
                        isSelected
                          ? 'border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500'
                          : 'border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/70 hover:border-emerald-500/40'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 rounded-md px-2 py-0.5">
                            {matched.brand}
                          </span>
                          <span className="text-[11px] font-mono font-semibold text-slate-600 dark:text-zinc-300">
                            {matched.protocol}
                          </span>
                          {pulseCount > 0 && (
                            <span className="text-[10px] font-mono text-slate-500 dark:text-zinc-400">
                              · {pulseCount} pulsa
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                          Terdeteksi {formatLastSeenLabel(item.createdAt, nowMs)}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {onTriggerReplayIr && (
                          <button
                            type="button"
                            disabled={isReplayingRaw}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleReplayCapturedSignal(item);
                            }}
                            className="h-7 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-sky-500/50 px-2.5 text-[11px] font-bold text-slate-700 dark:text-zinc-200 transition-colors"
                          >
                            Tes Sinyal
                          </button>
                        )}
                        <span
                          className={`h-7 inline-flex items-center rounded-lg px-2.5 text-[11px] font-bold ${
                            isSelected
                              ? 'bg-emerald-500 text-zinc-950'
                              : 'bg-slate-200/80 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300'
                          }`}
                        >
                          {isSelected ? 'Aktif' : 'Pilih'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* RIGHT COLUMN (7 COLS): Sinyal Terdeteksi -> Kontrol Langsung & Simpan Perangkat AC */}
        <section className="lg:col-span-7 rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-5 sm:p-6 shadow-sm flex flex-col justify-between gap-5">
          {!activeCapture || !activeMatchedProfile ? (
            <div className="my-auto py-12 text-center space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-sky-500/10 border border-sky-500/20 text-sky-500 flex items-center justify-center mx-auto">
                <Sliders className="w-6 h-6" />
              </div>
              <div className="space-y-1 max-w-sm mx-auto">
                <h2 className="text-base font-bold text-slate-900 dark:text-zinc-50">
                  Menunggu Sinyal Remote Terdeteksi
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                  Tekan tombol <strong>Mulai Scan Remote (30 Detik)</strong> di sebelah kiri lalu tekan tombol Power pada remote AC Anda. Setelah sinyal tertangkap, panel kontrol dan penyimpanan AC akan muncul otomatis di sini.
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* Top Detected Signal Header + Replay Button */}
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-slate-100 dark:border-zinc-800">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                      <CheckCircle2 className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 rounded-full px-2.5 py-0.5">
                          Sinyal Remote Terdeteksi
                        </span>
                        <span className="text-xs font-mono font-bold text-slate-600 dark:text-zinc-300">
                          {activeMatchedProfile.protocol} ({activeMatchedProfile.bits}-bit)
                        </span>
                        {activePulseCount > 0 && (
                          <span className="text-[11px] font-mono text-slate-500 dark:text-zinc-400">
                            · {activePulseCount} titik pulsa
                          </span>
                        )}
                      </div>
                      <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-zinc-50 mt-0.5 truncate">
                        {activeMatchedProfile.brand} — {activeMatchedProfile.modelSeries}
                      </h2>
                    </div>
                  </div>

                  {onTriggerReplayIr && (
                    <button
                      type="button"
                      disabled={!activeNodeId || isReplayingRaw}
                      onClick={() => void handleReplayCapturedSignal(activeCapture)}
                      className="h-9 inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 px-3.5 text-xs font-bold text-sky-700 dark:text-sky-300 shrink-0 disabled:opacity-45 transition-colors"
                    >
                      {isReplayingRaw ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>Pancar Ulang Sinyal Remote</span>
                    </button>
                  )}
                </div>

                {/* Interactive Live AC Controls Built from Detected Signal */}
                <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800/90 bg-slate-50/70 dark:bg-zinc-950/60 p-4 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-800 dark:text-zinc-100">
                      Kontrol Langsung AC ({activeMatchedProfile.brand})
                    </span>
                    <span className="text-[11px] font-mono font-semibold text-slate-500 dark:text-zinc-400">
                      {controlState.power ? 'Power ON' : 'Standby'} · {controlState.temp}°C
                    </span>
                  </div>

                  {/* Row 1: Power ON/OFF & Temperature 16-30°C */}
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                    <button
                      type="button"
                      disabled={!activeNodeId || isSendingSignal}
                      onClick={() => {
                        const nextPower = !controlState.power;
                        void handleDispatchLiveControl(
                          { power: nextPower },
                          nextPower ? 'Power ON' : 'Power OFF'
                        );
                      }}
                      className={`sm:col-span-4 h-12 inline-flex items-center justify-center gap-2 rounded-2xl px-4 text-xs sm:text-sm font-bold transition-all disabled:opacity-45 ${
                        controlState.power
                          ? 'bg-emerald-500 text-zinc-950 shadow-sm shadow-emerald-500/25 hover:bg-emerald-400'
                          : 'bg-slate-200 dark:bg-zinc-800 text-slate-700 dark:text-zinc-200'
                      }`}
                    >
                      <Power className="w-4 h-4" />
                      <span>{controlState.power ? 'Power ON' : 'Power OFF'}</span>
                    </button>

                    <div className="sm:col-span-8 flex items-center justify-between gap-2 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-3 py-1.5">
                      <button
                        type="button"
                        aria-label="Turunkan suhu"
                        disabled={
                          !activeNodeId ||
                          isSendingSignal ||
                          controlState.temp <= MIN_AC_TEMP
                        }
                        onClick={() => {
                          const nextTemp = Math.max(
                            MIN_AC_TEMP,
                            controlState.temp - 1
                          );
                          void handleDispatchLiveControl(
                            { temp: nextTemp, power: true },
                            `Suhu ${nextTemp}°C`
                          );
                        }}
                        className="w-9 h-9 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 flex items-center justify-center text-slate-800 dark:text-zinc-100 hover:border-sky-500/50 disabled:opacity-40"
                      >
                        <Minus className="w-4 h-4" />
                      </button>

                      <div className="text-center">
                        <span className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-zinc-50">
                          {controlState.temp}°C
                        </span>
                        <span className="block text-[10px] font-mono text-slate-400">
                          Rentang {MIN_AC_TEMP}°C – {MAX_AC_TEMP}°C
                        </span>
                      </div>

                      <button
                        type="button"
                        aria-label="Naikkan suhu"
                        disabled={
                          !activeNodeId ||
                          isSendingSignal ||
                          controlState.temp >= MAX_AC_TEMP
                        }
                        onClick={() => {
                          const nextTemp = Math.min(
                            MAX_AC_TEMP,
                            controlState.temp + 1
                          );
                          void handleDispatchLiveControl(
                            { temp: nextTemp, power: true },
                            `Suhu ${nextTemp}°C`
                          );
                        }}
                        className="w-9 h-9 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 flex items-center justify-center text-slate-800 dark:text-zinc-100 hover:border-sky-500/50 disabled:opacity-40"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Row 2: Mode AC (Cool, Dry, Fan, Auto) */}
                  <div className="space-y-1.5">
                    <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400">
                      Mode Pendinginan
                    </span>
                    <div className="grid grid-cols-4 gap-1.5">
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
                      ).map((m) => {
                        const Icon = m.icon;
                        const active = controlState.mode === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            disabled={!activeNodeId || isSendingSignal}
                            onClick={() =>
                              void handleDispatchLiveControl(
                                { mode: m.id, power: true },
                                `Mode ${m.label}`
                              )
                            }
                            className={`h-9 rounded-xl border text-xs font-bold inline-flex items-center justify-center gap-1 transition-colors disabled:opacity-45 ${
                              active
                                ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-300'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                            <span>{m.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Row 3: Fan Speed (Auto, Low, Med, High) & Swing */}
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                    <div className="sm:col-span-8 space-y-1.5">
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400 flex items-center gap-1">
                        <Wind className="w-3.5 h-3.5 text-sky-500" />
                        <span>Kecepatan Kipas</span>
                      </span>
                      <div className="grid grid-cols-4 gap-1.5">
                        {(
                          [
                            { id: 'auto', label: 'Auto' },
                            { id: 'low', label: 'Low' },
                            { id: 'med', label: 'Med' },
                            { id: 'high', label: 'High' },
                          ] as { id: FanSpeed; label: string }[]
                        ).map((f) => {
                          const active = controlState.fan === f.id;
                          return (
                            <button
                              key={f.id}
                              type="button"
                              disabled={!activeNodeId || isSendingSignal}
                              onClick={() =>
                                void handleDispatchLiveControl(
                                  { fan: f.id, power: true },
                                  `Kipas ${f.label}`
                                )
                              }
                              className={`h-9 rounded-xl border text-xs font-bold transition-colors disabled:opacity-45 ${
                                active
                                  ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                  : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-300'
                              }`}
                            >
                              {f.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="sm:col-span-4 space-y-1.5">
                      <span className="text-[11px] font-semibold text-slate-600 dark:text-zinc-400 flex items-center gap-1">
                        <ArrowUpDown className="w-3.5 h-3.5 text-sky-500" />
                        <span>Swing</span>
                      </span>
                      <button
                        type="button"
                        disabled={!activeNodeId || isSendingSignal}
                        onClick={() => {
                          const nextSwing = !controlState.swing;
                          void handleDispatchLiveControl(
                            { swing: nextSwing, power: true },
                            nextSwing ? 'Swing ON' : 'Swing OFF'
                          );
                        }}
                        className={`w-full h-9 rounded-xl border text-xs font-bold transition-colors disabled:opacity-45 ${
                          controlState.swing
                            ? 'border-sky-500 bg-sky-500 text-white'
                            : 'border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-300'
                        }`}
                      >
                        {controlState.swing ? 'Swing ON' : 'Swing OFF'}
                      </button>
                    </div>
                  </div>

                  {controlFeedback && (
                    <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 text-center pt-1">
                      {controlFeedback}
                    </p>
                  )}
                </div>
              </div>

              {/* Save & Build Full AC Controller Form */}
              <form
                onSubmit={handleSaveAndBuildController}
                className="space-y-3 pt-2 border-t border-slate-100 dark:border-zinc-800"
              >
                <div className="space-y-1.5">
                  <label
                    htmlFor="input-scanned-ac-name"
                    className="block text-xs font-bold text-slate-700 dark:text-zinc-300"
                  >
                    Nama Kontrol AC
                  </label>
                  <input
                    id="input-scanned-ac-name"
                    type="text"
                    value={applianceName}
                    onChange={(e) => {
                      setCustomApplianceName(e.target.value);
                      setNameError('');
                    }}
                    placeholder="Contoh: AC Kamar Utama"
                    className="w-full h-11 rounded-xl border border-slate-300 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 px-3.5 text-sm text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {ROOM_NAME_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          setCustomApplianceName(preset);
                          setNameError('');
                        }}
                        className="rounded-lg border border-slate-200 dark:border-zinc-800 bg-slate-100/80 dark:bg-zinc-800/70 hover:border-emerald-500/40 px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:text-zinc-300"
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
                  <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                    <p>
                      Tipe sinyal ini juga digunakan oleh{' '}
                      <strong>{samePinCollision.name}</strong>
                    </p>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row items-center gap-2.5 pt-1">
                  <button
                    type="submit"
                    className="w-full sm:flex-1 h-11 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs sm:text-sm font-bold shadow-md shadow-emerald-500/20 transition-colors"
                  >
                    Simpan &amp; Buat Kontrol AC
                  </button>

                  {primaryAppliance && onApplyDynamicProtocol && (
                    <button
                      type="button"
                      disabled={!activeNodeId || isApplyingExisting}
                      onClick={() => void handleApplyToExistingAppliance()}
                      className="w-full sm:w-auto h-11 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:border-sky-500/50 px-4 text-xs font-bold text-slate-700 dark:text-zinc-200 disabled:opacity-45 transition-colors whitespace-nowrap"
                    >
                      {isApplyingExisting
                        ? 'Memperbarui...'
                        : `Gunakan pada ${primaryAppliance.name}`}
                    </button>
                  )}
                </div>
              </form>
            </>
          )}
        </section>
      </div>

      {/* STATUS PERINTAH TERAKHIR */}
      <section className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-4 sm:p-5 space-y-3 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-sky-500" />
            <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-zinc-50">
              Status Perintah Terakhir
            </h2>
          </div>
          <span className="text-[11px] text-slate-500 dark:text-zinc-400">
            Otomatis diperbarui
          </span>
        </div>

        {recentScannerCommands.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            Belum ada perintah yang dikirim
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {recentScannerCommands.map((cmd) => (
              <div
                key={cmd.id}
                className="rounded-2xl border border-slate-200/70 dark:border-zinc-800/80 bg-slate-50/70 dark:bg-zinc-950/70 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-slate-800 dark:text-zinc-100 truncate">
                    {formatFriendlyCommandSummary(cmd.actionSummary)}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                    {formatTimeHHMMSS(cmd.createdAt)}
                  </p>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0 ${
                    cmd.status === 'executed'
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25'
                      : cmd.status === 'pending'
                      ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/25'
                      : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/25'
                  }`}
                >
                  {cmd.status === 'executed'
                    ? 'Terkirim'
                    : cmd.status === 'pending'
                    ? 'Menunggu'
                    : 'Gagal'}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
