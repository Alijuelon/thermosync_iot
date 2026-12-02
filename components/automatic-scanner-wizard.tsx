'use client';

import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Radio,
  CheckCircle2,
  Power,
  PowerOff,
  AlertTriangle,
  Loader2,
  RefreshCw,
  Wifi,
  WifiOff,
  Clock,
  Square,
  ArrowLeft,
  ArrowRight,
  Trash2,
  X,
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
  onDeleteLearnedIrCode?: (codeId: string) => Promise<void> | void;
}

const ROOM_NAME_PRESETS = [
  'AC Kamar Utama',
  'AC Ruang Tamu',
  'AC Ruang Kerja',
  'AC Kamar Anak',
];

type ScannerWizardStep = 'scan' | 'list';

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
  onSendTestIrSignal,
  onApplyDynamicProtocol,
  onSaveScannedAppliance,
  onDeleteLearnedIrCode,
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

  // Step Wizard State (Tahap 1: Scan Remote -> Tahap 2: List & Tes Sinyal -> Pop-up Simpan)
  const [wizardStep, setWizardStep] = useState<ScannerWizardStep>('scan');
  const [isSaveModalOpen, setIsSaveModalOpen] = useState<boolean>(false);

  // Remote Scan 30-second state & baseline tracking so any newly detected signal auto-directs to List & Tes Sinyal
  const [isListeningIr, setIsListeningIr] = useState<boolean>(false);
  const [baselineTopCodeId, setBaselineTopCodeId] = useState<string>(
    nodeLearnedCodes[0]?.id || ''
  );
  const [scanSecondsLeft, setScanSecondsLeft] = useState<number>(0);
  const [isActivatingLearn, setIsActivatingLearn] = useState<boolean>(false);
  const [isStoppingLearn, setIsStoppingLearn] = useState<boolean>(false);
  const [isRefreshingCodes, setIsRefreshingCodes] = useState<boolean>(false);
  const [learnFeedback, setLearnFeedback] = useState<string>('');

  // Selected / Detected Remote Signal State
  const [selectedCodeId, setSelectedCodeId] = useState<string>('');
  const [confirmDeleteCodeId, setConfirmDeleteCodeId] = useState<string | null>(
    null
  );

  // Inline Test ON/OFF State
  const [testingActionKey, setTestingActionKey] = useState<string | null>(null);
  const [lastTestedPower, setLastTestedPower] = useState<boolean>(true);
  const [isApplyingExisting, setIsApplyingExisting] = useState<boolean>(false);
  const [controlFeedback, setControlFeedback] = useState<string>('');

  // Save AC Form State (inside Pop-Up Modal)
  const [customApplianceName, setCustomApplianceName] = useState<string | null>(
    null
  );
  const [nameError, setNameError] = useState<string>('');

  const topNodeCode = nodeLearnedCodes[0] || learnedIrCodes[0] || null;
  const hasNewCodeDetected = Boolean(
    topNodeCode && topNodeCode.id !== baselineTopCodeId
  );
  const effectiveIsListening = isListeningIr && !hasNewCodeDetected;

  // Automatically direct to "List & Tes Sinyal" as soon as a new remote signal is detected
  const effectiveWizardStep: ScannerWizardStep = hasNewCodeDetected
    ? 'list'
    : wizardStep;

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
      ? `AC ${activeMatchedProfile.brand}`
      : '';

  // Auto-poll Supabase while on Scanner page (fast 2s during active scan, 3s in standby)
  useEffect(() => {
    const pollIntervalMs = effectiveIsListening ? 2000 : 3000;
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

  // Switch back to Stage 1 (Scanning) and sync baseline so only brand-new scans trigger auto-redirect
  const handleGoToScanStep = () => {
    setIsListeningIr(false);
    setBaselineTopCodeId(topNodeCode?.id || '');
    setWizardStep('scan');
  };

  // Switch to Stage 2 (List & Tes Sinyal)
  const handleGoToListStep = () => {
    setIsListeningIr(false);
    setBaselineTopCodeId(topNodeCode?.id || '');
    setWizardStep('list');
  };

  // Activate 30s Remote Scan (learn_ir)
  const handleStartRemoteScan = async () => {
    if (!activeNodeId || !onTriggerLearnIr) return;
    setBaselineTopCodeId(topNodeCode?.id || '');
    setWizardStep('scan');
    setIsSaveModalOpen(false);
    setIsActivatingLearn(true);
    setLearnFeedback('Mengaktifkan sensor pemindai remote...');
    try {
      await onTriggerLearnIr(activeNodeId);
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

  // Inline Tes ON / Tes OFF directly on a detected signal row
  const handleQuickTestPower = async (
    item: LearnedIrCode,
    targetPower: boolean
  ) => {
    if (!activeNodeId || !onSendTestIrSignal) return;
    const matched = matchCapturedProtocolToProfile(
      item.protocol,
      item.bits,
      item.rawHex
    );
    setIsListeningIr(false);
    setBaselineTopCodeId(topNodeCode?.id || '');
    setSelectedCodeId(item.id);
    setWizardStep('list');
    setLastTestedPower(targetPower);
    const key = `${item.id}:${targetPower ? 'on' : 'off'}`;
    setTestingActionKey(key);
    const actionLabel = targetPower ? 'Tes ON (24°C)' : 'Tes OFF';
    setControlFeedback(`Mengirim ${actionLabel} (${matched.brand})...`);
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
      setControlFeedback(
        res.ok
          ? `${actionLabel} terkirim ke AC (${matched.brand}) · Klik Simpan jika AC merespons`
          : res.error || 'Gagal mengirim sinyal tes ke AC'
      );
    } finally {
      setTestingActionKey(null);
    }
  };

  // Open Save Modal directly for a specific detected signal row
  const handleOpenSaveModalForItem = (item: LearnedIrCode) => {
    const matched = matchCapturedProtocolToProfile(
      item.protocol,
      item.bits,
      item.rawHex
    );
    setIsListeningIr(false);
    setBaselineTopCodeId(topNodeCode?.id || '');
    setSelectedCodeId(item.id);
    setWizardStep('list');
    setCustomApplianceName(`AC ${matched.brand}`);
    setNameError('');
    setIsSaveModalOpen(true);
  };

  // Delete a detected signal row
  const handleConfirmDeleteSignal = async (item: LearnedIrCode) => {
    setConfirmDeleteCodeId(null);
    if (selectedCodeId === item.id) {
      setSelectedCodeId('');
    }
    if (baselineTopCodeId === item.id) {
      const nextRemaining = nodeLearnedCodes.find((c) => c.id !== item.id);
      setBaselineTopCodeId(nextRemaining?.id || '');
    }
    if (onDeleteLearnedIrCode) {
      await onDeleteLearnedIrCode(item.id);
    }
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
        state: {
          power: lastTestedPower,
          temp: 24,
          mode: 'cool',
          fan: 'auto',
          swing: false,
        },
      });
      setControlFeedback(
        res.ok
          ? `Kontrol ${primaryAppliance.name} berhasil diperbarui ke sinyal remote ini`
          : res.error || 'Gagal memperbarui perangkat AC'
      );
      if (res.ok) {
        setIsSaveModalOpen(false);
      }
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

    setIsSaveModalOpen(false);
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

  return (
    <div className="space-y-4">
      {/* Compact Header & Step Progress Indicator */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-50">
            Scan Remote AC
          </h1>
          <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
            Pindai sinyal remote, langsung tes ON/OFF &amp; simpan dari daftar sinyal yang terdeteksi
          </p>
        </div>

        {/* 3-Step Pill Progress Indicator */}
        <div className="inline-flex items-center gap-1.5 rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-1.5 text-xs font-bold shadow-2xs self-start sm:self-auto">
          <button
            type="button"
            onClick={handleGoToScanStep}
            className={`rounded-xl px-2.5 py-1 transition-colors flex items-center gap-1.5 ${
              effectiveWizardStep === 'scan'
                ? 'bg-emerald-500 text-zinc-950'
                : 'text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800'
            }`}
          >
            <span className="w-4 h-4 rounded-full bg-black/15 dark:bg-white/15 inline-flex items-center justify-center text-[10px]">
              1
            </span>
            <span>Scanning</span>
          </button>

          <span className="text-slate-300 dark:text-zinc-700">→</span>

          <button
            type="button"
            disabled={nodeLearnedCodes.length === 0}
            onClick={handleGoToListStep}
            className={`rounded-xl px-2.5 py-1 transition-colors flex items-center gap-1.5 disabled:opacity-40 ${
              effectiveWizardStep === 'list' && !isSaveModalOpen
                ? 'bg-emerald-500 text-zinc-950'
                : 'text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800'
            }`}
          >
            <span className="w-4 h-4 rounded-full bg-black/15 dark:bg-white/15 inline-flex items-center justify-center text-[10px]">
              2
            </span>
            <span>List &amp; Tes Sinyal ({nodeLearnedCodes.length})</span>
          </button>

          <span className="text-slate-300 dark:text-zinc-700">→</span>

          <button
            type="button"
            disabled={!activeMatchedProfile}
            onClick={() => {
              if (activeCapture) {
                handleOpenSaveModalForItem(activeCapture);
              }
            }}
            className={`rounded-xl px-2.5 py-1 transition-colors flex items-center gap-1.5 disabled:opacity-40 ${
              isSaveModalOpen
                ? 'bg-emerald-500 text-zinc-950'
                : 'text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-zinc-800'
            }`}
          >
            <span className="w-4 h-4 rounded-full bg-black/15 dark:bg-white/15 inline-flex items-center justify-center text-[10px]">
              3
            </span>
            <span>Simpan</span>
          </button>
        </div>
      </div>

      {/* Compact Device Status Strip */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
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
              {selectedHub && (
                <span className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                  · {[
                    selectedHub.wifiSsid ? `WiFi ${selectedHub.wifiSsid}` : null,
                    `Aktif ${formatLastSeenLabel(selectedHub.lastSeen, nowMs)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              )}
            </div>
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

      {/* STEP CONTAINER: Tahap 1 (Scanning) -> Auto-redirect to Tahap 2 (List & Tes Sinyal) */}
      <AnimatePresence mode="wait">
        {effectiveWizardStep === 'scan' ? (
          /* TAHAP 1: SCANNING REMOTE (30 DETIK) */
          <motion.section
            key="step-1-scan"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.16 }}
            className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-5 sm:p-7 flex flex-col items-center justify-center text-center shadow-sm"
          >
            <div className="relative w-28 h-28 flex items-center justify-center">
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
                    className="absolute w-22 h-22 rounded-full border-2 border-emerald-400/60 bg-emerald-500/10"
                  />
                </>
              ) : (
                <div className="absolute w-22 h-22 rounded-full border border-sky-500/25 bg-sky-500/5" />
              )}

              <div
                className={`relative z-10 w-13 h-13 rounded-full flex items-center justify-center shadow-lg ${
                  effectiveIsListening
                    ? 'bg-emerald-500 text-zinc-950 shadow-emerald-500/30'
                    : 'bg-sky-500 text-white shadow-sky-500/30'
                }`}
              >
                <Radio className="w-6 h-6" />
              </div>
            </div>

            <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 px-3 py-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
              <span
                className={`w-2 h-2 rounded-full ${
                  effectiveIsListening
                    ? 'bg-emerald-500 animate-ping'
                    : 'bg-sky-500'
                }`}
              />
              <span>
                {effectiveIsListening
                  ? `Memindai Sinyal Remote (${scanSecondsLeft} dtk)`
                  : 'Siap Memindai Remote AC'}
              </span>
            </div>

            <h2 className="mt-2 text-base sm:text-lg font-bold text-slate-900 dark:text-zinc-100">
              Arahkan Remote AC ke Perangkat Lalu Tekan Tombol Power
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-zinc-400 max-w-md">
              Begitu sinyal remote terdeteksi oleh ESP8266, Anda akan langsung
              diarahkan ke daftar sinyal untuk tes ON/OFF dan menyimpan AC.
            </p>

            <div className="mt-4 w-full max-w-md flex flex-col sm:flex-row items-center justify-center gap-2.5">
              {!effectiveIsListening ? (
                <button
                  type="button"
                  disabled={!activeNodeId || isActivatingLearn}
                  onClick={() => void handleStartRemoteScan()}
                  className="w-full sm:flex-1 h-11 inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs sm:text-sm font-bold disabled:opacity-45 transition-colors shadow-sm shadow-emerald-500/20"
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
                  className="w-full sm:flex-1 h-11 inline-flex items-center justify-center gap-2 rounded-2xl bg-rose-600 hover:bg-rose-500 text-white text-xs sm:text-sm font-bold disabled:opacity-45 transition-colors shadow-sm"
                >
                  {isStoppingLearn ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Square className="w-4 h-4" />
                  )}
                  <span>Hentikan Scan ({scanSecondsLeft}d)</span>
                </button>
              )}

              {nodeLearnedCodes.length > 0 && (
                <button
                  type="button"
                  onClick={handleGoToListStep}
                  className="w-full sm:w-auto h-11 inline-flex items-center justify-center gap-1.5 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:border-sky-500/40 px-4 text-xs font-bold text-slate-700 dark:text-zinc-200 transition-colors whitespace-nowrap"
                >
                  <span>Buka List &amp; Tes Sinyal ({nodeLearnedCodes.length})</span>
                  <ArrowRight className="w-3.5 h-3.5 text-sky-500" />
                </button>
              )}
            </div>

            {learnFeedback && (
              <p className="mt-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                {learnFeedback}
              </p>
            )}
          </motion.section>
        ) : (
          /* TAHAP 2: LIST HASIL DETEKSI SINYAL (Langsung dengan Tombol Tes ON, Tes OFF, Simpan & Hapus di Sampingnya) */
          <motion.section
            key="step-2-list"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.16 }}
            className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-4 sm:p-5 shadow-sm space-y-3.5"
          >
            {/* Header Bar of List & Tes Sinyal */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-zinc-800">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleGoToScanStep}
                  className="h-8 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:bg-slate-100 dark:hover:bg-zinc-800 px-3 text-xs font-bold text-slate-700 dark:text-zinc-200 transition-colors"
                >
                  <ArrowLeft className="w-3.5 h-3.5 text-sky-500" />
                  <span>Scan Baru</span>
                </button>
                <div>
                  <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-zinc-50">
                    Daftar Sinyal Terdeteksi ({nodeLearnedCodes.length})
                  </h2>
                </div>
              </div>

              {controlFeedback && (
                <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                  {controlFeedback}
                </span>
              )}
            </div>

            {nodeLearnedCodes.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 dark:border-zinc-800 p-6 text-center space-y-2.5">
                <p className="text-xs font-bold text-slate-700 dark:text-zinc-200">
                  Belum Ada Sinyal Remote yang Tersimpan
                </p>
                <button
                  type="button"
                  onClick={handleGoToScanStep}
                  className="h-9 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 px-4 text-xs font-bold"
                >
                  Mulai Scan Remote
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                {nodeLearnedCodes.map((item) => {
                  const matched = matchCapturedProtocolToProfile(
                    item.protocol,
                    item.bits,
                    item.rawHex
                  );
                  const isSelected = activeCapture?.id === item.id;
                  const isTestingOn = testingActionKey === `${item.id}:on`;
                  const isTestingOff = testingActionKey === `${item.id}:off`;
                  const isConfirmingDelete = confirmDeleteCodeId === item.id;

                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        setBaselineTopCodeId(topNodeCode?.id || '');
                        setSelectedCodeId(item.id);
                      }}
                      className={`rounded-2xl border p-3 sm:p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all ${
                        isSelected
                          ? 'border-emerald-500/70 bg-emerald-500/5 ring-1 ring-emerald-500/30'
                          : 'border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/70'
                      }`}
                    >
                      {/* Signal Info */}
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-2 py-0.5">
                            {matched.brand}
                          </span>
                          <span className="text-xs font-mono font-bold text-slate-800 dark:text-zinc-200">
                            {matched.protocol} ({matched.bits}-bit)
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                            · {formatLastSeenLabel(item.createdAt, nowMs)}
                          </span>
                        </div>
                        {item.rawHex && (
                          <p className="text-[11px] font-mono text-slate-500 dark:text-zinc-400 truncate max-w-md">
                            HEX: {item.rawHex}
                          </p>
                        )}
                      </div>

                      {/* Inline Action Buttons: Tes ON, Tes OFF, Simpan, Hapus */}
                      <div
                        className="flex flex-wrap items-center gap-1.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {isConfirmingDelete ? (
                          <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs">
                            <span className="font-semibold text-rose-700 dark:text-rose-300">
                              Hapus sinyal?
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleConfirmDeleteSignal(item)}
                              className="h-7 rounded-lg bg-rose-600 hover:bg-rose-500 text-white px-2.5 font-bold"
                            >
                              Ya
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteCodeId(null)}
                              className="h-7 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 font-medium"
                            >
                              Batal
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={!activeNodeId || Boolean(testingActionKey)}
                              onClick={() =>
                                void handleQuickTestPower(item, true)
                              }
                              className="h-8 inline-flex items-center gap-1 rounded-xl border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 px-2.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 disabled:opacity-45 transition-colors"
                              title="Tes Nyalakan AC (24°C Cool)"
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
                              disabled={!activeNodeId || Boolean(testingActionKey)}
                              onClick={() =>
                                void handleQuickTestPower(item, false)
                              }
                              className="h-8 inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:border-rose-500/40 hover:text-rose-600 dark:hover:text-rose-400 px-2.5 text-xs font-bold text-slate-700 dark:text-zinc-200 disabled:opacity-45 transition-colors"
                              title="Tes Matikan AC"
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
                              onClick={() => handleOpenSaveModalForItem(item)}
                              className="h-8 inline-flex items-center gap-1 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 px-3 text-xs font-bold shadow-2xs transition-colors"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Simpan</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setConfirmDeleteCodeId(item.id)}
                              aria-label={`Hapus sinyal ${matched.brand}`}
                              title="Hapus sinyal ini"
                              className="h-8 inline-flex items-center gap-1 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 text-xs font-semibold text-rose-600 dark:text-rose-400 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Hapus</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </motion.section>
        )}
      </AnimatePresence>

      {/* POP-UP MODAL (TAHAP 3): SIMPAN AC SETELAH TESTING BERHASIL */}
      <AnimatePresence>
        {isSaveModalOpen && activeMatchedProfile && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-save-scanned-ac-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.16 }}
              className="w-full max-w-md rounded-3xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4 shadow-2xl"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-5 h-5" />
                  </div>
                  <div>
                    <h3
                      id="modal-save-scanned-ac-title"
                      className="text-base font-bold text-slate-900 dark:text-zinc-50"
                    >
                      Simpan Perangkat AC
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-zinc-400">
                      {activeMatchedProfile.brand} · {activeMatchedProfile.protocol} ({activeMatchedProfile.bits}-bit)
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsSaveModalOpen(false)}
                  aria-label="Tutup pop up simpan AC"
                  className="w-8 h-8 rounded-xl border border-slate-200 dark:border-zinc-800 flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveAndBuildController} className="space-y-3.5">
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

                <div className="flex flex-col gap-2 pt-1">
                  <button
                    type="submit"
                    className="w-full h-11 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs sm:text-sm font-bold shadow-md shadow-emerald-500/20 transition-colors"
                  >
                    Simpan &amp; Buka Remote AC
                  </button>

                  {primaryAppliance && onApplyDynamicProtocol && (
                    <button
                      type="button"
                      disabled={!activeNodeId || isApplyingExisting}
                      onClick={() => void handleApplyToExistingAppliance()}
                      className="w-full h-10 rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:border-sky-500/50 px-4 text-xs font-bold text-slate-700 dark:text-zinc-200 disabled:opacity-45 transition-colors"
                    >
                      {isApplyingExisting
                        ? 'Memperbarui...'
                        : `Perbarui Protokol pada ${primaryAppliance.name}`}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsSaveModalOpen(false)}
                    className="w-full h-9 rounded-xl text-xs font-semibold text-slate-500 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-zinc-200"
                  >
                    Batal
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* STATUS PERINTAH TERAKHIR (Tetap Ditampilkan di Bawah) */}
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
