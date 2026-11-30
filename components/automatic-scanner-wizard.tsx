'use client';

import React, { useState } from 'react';
import { motion } from 'motion/react';
import {
  Radio,
  Zap,
  CheckCircle2,
  Power,
  Volume2,
  AlertTriangle,
  Search,
  Loader2,
  Sliders,
  RefreshCw,
  Wifi,
  WifiOff,
  Snowflake,
  Droplets,
  Fan,
  Sparkles,
  ArrowUpDown,
  Minus,
  Plus,
  Send,
  Clock,
  Code2,
  Cpu,
} from 'lucide-react';
import {
  AC_BRANDS,
  DYNAMIC_IR_PROTOCOL_OPTIONS,
  getDynamicProtocolOption,
  isEsp32Online,
  getProtocolsByBrand,
  getIrChannelInfo,
  detectSamePinBrandCollision,
  matchCapturedProtocolToProfile,
  formatLastSeenLabel,
  formatTimeHHMMSS,
  type ESP32Node,
  type ACAppliance,
  type DeviceCommand,
  type IRProtocolProfile,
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
  }) => void;
}

type MainScannerMethod = 'dynamic_protocol' | 'ir_remote' | 'smart_bruteforce';

export function AutomaticScannerWizard({
  esp32Nodes,
  appliances,
  commands = [],
  learnedIrCodes = [],
  initialEsp32Id,
  nowMs,
  onRefreshSync,
  onTriggerLearnIr,
  onTriggerTestIrHardware,
  onSendTestIrSignal,
  onApplyDynamicProtocol,
  onSaveScannedAppliance,
}: AutomaticScannerWizardProps) {
  const onlineNodes = esp32Nodes.filter((n) => isEsp32Online(n.lastSeen, nowMs));
  const [selectedEsp32Id, setSelectedEsp32Id] = useState<string>(
    initialEsp32Id || onlineNodes[0]?.id || esp32Nodes[0]?.id || ''
  );
  const [selectedIrTxPin] = useState<IrTxPin>(23);
  const [activeMethod, setActiveMethod] =
    useState<MainScannerMethod>('dynamic_protocol');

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

  // Method 1: Dynamic Protocol Selector & Live AC Control State
  const [dynamicProtocol, setDynamicProtocol] = useState<string>(
    primaryAppliance?.protocol?.toUpperCase() || 'COOLIX'
  );
  const [dynPower, setDynPower] = useState<boolean>(
    primaryAppliance?.state.power ?? true
  );
  const [dynTemp, setDynTemp] = useState<number>(
    Math.min(30, Math.max(17, primaryAppliance?.state.temp ?? 24))
  );
  const [dynMode, setDynMode] = useState<ACMode>(
    primaryAppliance?.state.mode ?? 'cool'
  );
  const [dynFan, setDynFan] = useState<FanSpeed>(
    primaryAppliance?.state.fan ?? 'auto'
  );
  const [dynSwing, setDynSwing] = useState<boolean>(
    primaryAppliance?.state.swing ?? false
  );
  const [showJsonPreview, setShowJsonPreview] = useState<boolean>(false);
  const [dynamicFeedback, setDynamicFeedback] = useState<string>('');
  const [isApplyingDynamic, setIsApplyingDynamic] = useState<boolean>(false);

  // Method 2: IR Receiver D6 Learning State
  const [isListeningIr, setIsListeningIr] = useState<boolean>(false);
  const [isActivatingLearn, setIsActivatingLearn] = useState<boolean>(false);
  const [isRefreshingCodes, setIsRefreshingCodes] = useState<boolean>(false);
  const [learnFeedback, setLearnFeedback] = useState<string>('');

  // Method 3: Smart Bruteforce / Brand Scanner State
  const [selectedBrand, setSelectedBrand] = useState<string>('Midea (SKEM)');
  const [brandSearchQuery, setBrandSearchQuery] = useState<string>('');
  const [bruteforceIndex, setBruteforceIndex] = useState<number>(0);
  const [lastFiredSignalText, setLastFiredSignalText] = useState<string>('');
  const [isSendingTest, setIsSendingTest] = useState<boolean>(false);
  const [isTriggeringTestIr, setIsTriggeringTestIr] = useState<boolean>(false);

  // Save AC Modal State
  const [detectedProfile, setDetectedProfile] =
    useState<IRProtocolProfile | null>(null);
  const [testPowerState, setTestPowerState] = useState<boolean>(true);
  const [testTempState, setTestTempState] = useState<number>(24);
  const [testFeedback, setTestFeedback] = useState<string>('');
  const [applianceName, setApplianceName] = useState<string>('');
  const [nameError, setNameError] = useState<string>('');

  const selectedDynamicOpt = getDynamicProtocolOption(dynamicProtocol);

  const nodeLearnedCodes = learnedIrCodes.filter(
    (code) => !activeNodeId || code.nodeId === activeNodeId
  );
  const latestNodeIrCapture = nodeLearnedCodes[0] || learnedIrCodes[0] || null;

  const recentScannerCommands = commands
    .filter((c) => !activeNodeId || c.esp32Id === activeNodeId)
    .slice(0, 4);

  const filteredBrands = AC_BRANDS.filter((b) =>
    b.toLowerCase().includes(brandSearchQuery.trim().toLowerCase())
  );

  const brandCandidates = getProtocolsByBrand(selectedBrand);
  const activeBruteforceProfile =
    brandCandidates[bruteforceIndex] || brandCandidates[0];

  const samePinCollision = detectedProfile
    ? detectSamePinBrandCollision(appliances, {
        esp32Id: activeNodeId,
        brand: detectedProfile.brand,
        protocol: detectedProfile.protocol,
        irTxPin: selectedIrTxPin,
      })
    : null;

  const dynamicPayloadPreview = {
    node_id: activeNodeId || 'esp8266-utama',
    command: 'set_ac',
    status: 'pending',
    payload: {
      power: dynPower,
      temp: dynTemp,
      mode: dynMode,
      fan: dynFan,
      swing: dynSwing,
      protocol: dynamicProtocol,
    },
  };

  // Dispatch dynamic protocol command (Method 1)
  const dispatchDynamicControl = async (
    nextOverrides?: Partial<ACState> & { protocol?: string },
    applyToAppliance: boolean = false
  ) => {
    if (!activeNodeId) return;
    const nextProto = (nextOverrides?.protocol || dynamicProtocol).toUpperCase();
    const protoOpt = getDynamicProtocolOption(nextProto);
    const nextState: ACState = {
      power: nextOverrides?.power ?? dynPower,
      temp: Math.min(30, Math.max(17, nextOverrides?.temp ?? dynTemp)),
      mode: nextOverrides?.mode ?? dynMode,
      fan: nextOverrides?.fan ?? dynFan,
      swing: nextOverrides?.swing ?? dynSwing,
    };

    setIsApplyingDynamic(true);
    setDynamicFeedback(`Mengirim ${nextProto}...`);

    try {
      if (applyToAppliance && onApplyDynamicProtocol) {
        const res = await onApplyDynamicProtocol({
          esp32Id: activeNodeId,
          applianceId: primaryAppliance?.id,
          protocol: nextProto,
          brand: protoOpt.brand,
          bits: protoOpt.bits,
          state: nextState,
        });
        setDynamicFeedback(
          res.ok
            ? `${nextProto} diterapkan · set_ac (pending)`
            : res.error || 'Gagal menyimpan perintah'
        );
      } else if (onSendTestIrSignal) {
        const res = await onSendTestIrSignal({
          esp32Id: activeNodeId,
          brand: protoOpt.brand,
          protocol: nextProto,
          bits: protoOpt.bits,
          power: nextState.power,
          temp: nextState.temp,
          mode: nextState.mode,
          fan: nextState.fan,
          swing: nextState.swing,
          label: `${nextProto} · ${nextState.power ? 'ON' : 'OFF'} · ${nextState.temp}°C · ${nextState.mode.toUpperCase()}`,
        });
        setDynamicFeedback(
          res.ok
            ? `Terkirim: ${nextProto} · ${nextState.power ? 'ON' : 'OFF'} ${nextState.temp}°C (pending)`
            : res.error || 'Gagal mengirim perintah'
        );
      }
    } finally {
      setIsApplyingDynamic(false);
    }
  };

  // Method 2: Activate D6 Learning Mode
  const handleActivateHardwareLearn = async () => {
    if (!activeNodeId || !onTriggerLearnIr) return;
    setIsActivatingLearn(true);
    setLearnFeedback('Mengirim learn_ir...');
    try {
      await onTriggerLearnIr(activeNodeId);
      setIsListeningIr(true);
      setLearnFeedback('learn_ir aktif · Tekan Power ke D6');
    } finally {
      setIsActivatingLearn(false);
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

  const handleTestLearnedCode = async (captured: LearnedIrCode) => {
    if (!activeNodeId || !onSendTestIrSignal) return;
    const matched = matchCapturedProtocolToProfile(
      captured.protocol,
      captured.bits,
      captured.rawHex
    );
    setIsSendingTest(true);
    setLearnFeedback(`Menguji ${matched.protocol}...`);
    try {
      const res = await onSendTestIrSignal({
        esp32Id: activeNodeId,
        brand: matched.brand,
        protocol: matched.protocol,
        bits: matched.bits,
        power: true,
        temp: 24,
        mode: 'cool',
        fan: 'auto',
        swing: false,
        label: `Uji D6 (${matched.protocol} · 24°C ON)`,
      });
      setLearnFeedback(
        res.ok
          ? `Uji ${matched.protocol} (${matched.bits}-bit) terkirim`
          : res.error || 'Gagal uji sinyal'
      );
    } finally {
      setIsSendingTest(false);
    }
  };

  const handleUseRealCapturedIr = (captured: LearnedIrCode) => {
    const matched = matchCapturedProtocolToProfile(
      captured.protocol,
      captured.bits,
      captured.rawHex
    );
    setDetectedProfile(matched);
    setIsListeningIr(false);
    setApplianceName(`AC ${matched.brand}`);
    setNameError('');
    setTestFeedback(`Scan D6 · ${matched.protocol} (${matched.bits}-bit)`);
  };

  // Method 3: Brand Bruteforce & hardware test_ir
  const handleSendBruteforceTest = async (profile: IRProtocolProfile) => {
    if (!activeNodeId || !onSendTestIrSignal) return;
    setIsSendingTest(true);
    setLastFiredSignalText(`Mengirim ${profile.protocol}...`);
    try {
      const res = await onSendTestIrSignal({
        esp32Id: activeNodeId,
        brand: profile.brand,
        protocol: profile.protocol,
        bits: profile.bits,
        power: true,
        temp: 24,
        mode: 'cool',
        fan: 'auto',
        swing: false,
        label: `Tes ${profile.brand} (${profile.protocol} · 24°C ON)`,
      });
      setLastFiredSignalText(
        res.ok
          ? `Terkirim: ${profile.protocol} (${profile.bits}-bit) · pending`
          : res.error || 'Gagal kirim tes'
      );
    } finally {
      setIsSendingTest(false);
    }
  };

  const handleTriggerHardwareTestIr = async () => {
    if (!activeNodeId || !onTriggerTestIrHardware) return;
    setIsTriggeringTestIr(true);
    setLastFiredSignalText('Mengirim test_ir (D2)...');
    try {
      await onTriggerTestIrHardware(activeNodeId);
      setLastFiredSignalText('Terkirim: test_ir D2 (pending)');
    } finally {
      setIsTriggeringTestIr(false);
    }
  };

  const handleConfirmProfileForSave = (profile: IRProtocolProfile) => {
    setDetectedProfile(profile);
    setApplianceName(`AC ${profile.brand}`);
    setNameError('');
    setTestFeedback('');
  };

  const handleFireTestCommand = async (
    label: string,
    overridePower?: boolean,
    overrideTemp?: number
  ) => {
    if (!detectedProfile || !activeNodeId || !onSendTestIrSignal) return;
    const powerVal = overridePower ?? testPowerState;
    const tempVal = overrideTemp ?? testTempState;
    setIsSendingTest(true);
    setTestFeedback(`Mengirim ${label}...`);
    try {
      const res = await onSendTestIrSignal({
        esp32Id: activeNodeId,
        brand: detectedProfile.brand,
        protocol: detectedProfile.protocol,
        bits: detectedProfile.bits,
        power: powerVal,
        temp: tempVal,
        mode: 'cool',
        fan: 'auto',
        swing: false,
        label: `Uji ${detectedProfile.brand} (${detectedProfile.protocol}): ${label}`,
      });
      setTestFeedback(
        res.ok
          ? `${label} · ${detectedProfile.protocol} (pending)`
          : res.error || 'Gagal kirim sinyal'
      );
    } finally {
      setIsSendingTest(false);
    }
  };

  const handleSubmitNewAppliance = (e: React.FormEvent) => {
    e.preventDefault();
    if (!detectedProfile) return;
    const trimmed = applianceName.trim();
    if (!trimmed) {
      setNameError('Nama AC wajib diisi.');
      return;
    }

    const methodLabel =
      activeMethod === 'dynamic_protocol'
        ? 'Protokol Dinamis'
        : activeMethod === 'ir_remote'
        ? 'Learning D6'
        : 'Scan Merek';

    onSaveScannedAppliance({
      esp32Id: activeNodeId,
      name: trimmed,
      brand: detectedProfile.brand,
      protocol: detectedProfile.protocol,
      protocolBits: detectedProfile.bits,
      irTxPin: selectedIrTxPin,
      tierMethod: `${methodLabel} (${selectedChannelInfo.shortBadge})`,
    });
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Executive Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-50">
          Scanner IR AC
        </h1>
        <span className="rounded-full bg-slate-100 dark:bg-zinc-800 px-3 py-1 text-xs font-semibold text-slate-600 dark:text-zinc-300">
          {DYNAMIC_IR_PROTOCOL_OPTIONS.length} Protokol · {AC_BRANDS.length}{' '}
          Merek
        </span>
      </div>

      {/* Hardware Node Status Strip (device_nodes) */}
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
                {selectedHub?.name || 'Belum Ada Node'}
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  selectedHubOnline
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/25'
                }`}
              >
                {selectedHubOnline ? 'Online' : 'Offline'}
              </span>
              {selectedHub?.firmwareVersion && (
                <span className="font-mono text-[10px] text-slate-500 dark:text-zinc-400">
                  {selectedHub.firmwareVersion}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5 truncate font-mono">
              {selectedHub
                ? [
                    selectedHub.id,
                    selectedHub.wifiSsid,
                    selectedHub.ipAddress,
                    formatLastSeenLabel(selectedHub.lastSeen, nowMs),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : 'Node belum terdaftar'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {esp32Nodes.length > 1 && (
            <select
              aria-label="Pilih Node ESP8266"
              value={activeNodeId}
              onChange={(e) => setSelectedEsp32Id(e.target.value)}
              className="h-8 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 px-2.5 text-xs font-semibold text-slate-800 dark:text-zinc-200"
            >
              {esp32Nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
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
              <span>Sinkronkan</span>
            </button>
          )}
        </div>
      </section>

      {/* 3 METODE KONFIGURASI & SCANNING AC */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <button
          type="button"
          onClick={() => setActiveMethod('dynamic_protocol')}
          className={`rounded-2xl border px-4 py-3 text-left transition-all flex items-center gap-3 shadow-xs ${
            activeMethod === 'dynamic_protocol'
              ? 'border-sky-500 bg-sky-500/10 ring-1 ring-sky-500'
              : 'border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 hover:border-sky-500/40'
          }`}
        >
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              activeMethod === 'dynamic_protocol'
                ? 'bg-sky-500 text-white shadow-sm shadow-sky-500/30'
                : 'bg-sky-500/10 text-sky-500'
            }`}
          >
            <Sliders className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <span className="text-sm font-bold text-slate-900 dark:text-zinc-50 block truncate">
              1. Protokol Dinamis
            </span>
            <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 block truncate">
              {DYNAMIC_IR_PROTOCOL_OPTIONS.length} Protokol · Tanpa Flash
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveMethod('ir_remote')}
          className={`rounded-2xl border px-4 py-3 text-left transition-all flex items-center gap-3 shadow-xs ${
            activeMethod === 'ir_remote'
              ? 'border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500'
              : 'border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 hover:border-emerald-500/40'
          }`}
        >
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              activeMethod === 'ir_remote'
                ? 'bg-emerald-500 text-zinc-950 shadow-sm shadow-emerald-500/30'
                : 'bg-emerald-500/10 text-emerald-500'
            }`}
          >
            <Radio className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <span className="text-sm font-bold text-slate-900 dark:text-zinc-50 block truncate">
              2. Learning Remote
            </span>
            <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 block truncate">
              Sensor D6 · VS1838B
            </span>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveMethod('smart_bruteforce')}
          className={`rounded-2xl border px-4 py-3 text-left transition-all flex items-center gap-3 shadow-xs ${
            activeMethod === 'smart_bruteforce'
              ? 'border-amber-500 bg-amber-500/10 ring-1 ring-amber-500'
              : 'border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 hover:border-amber-500/40'
          }`}
        >
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              activeMethod === 'smart_bruteforce'
                ? 'bg-amber-500 text-zinc-950 shadow-sm shadow-amber-500/30'
                : 'bg-amber-500/10 text-amber-500'
            }`}
          >
            <Zap className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <span className="text-sm font-bold text-slate-900 dark:text-zinc-50 block truncate">
              3. Scan Merek
            </span>
            <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 block truncate">
              {AC_BRANDS.length} Merek · IR D2
            </span>
          </div>
        </button>
      </div>

      {/* ================================================================= */}
      {/* METODE 1: PEMILIHAN MEREK / PROTOKOL AC SECARA DINAMIS            */}
      {/* ================================================================= */}
      {activeMethod === 'dynamic_protocol' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left Panel: Dropdown Protokol & Terapkan */}
          <section className="lg:col-span-5 rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-5 space-y-4 shadow-sm flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-zinc-50">
                  Merek &amp; Protokol AC
                </h2>
                <span className="rounded-lg bg-slate-100 dark:bg-zinc-800 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-600 dark:text-zinc-300">
                  IRremoteESP8266
                </span>
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="scanner-dynamic-protocol"
                  className="sr-only"
                >
                  Pilih Protokol IR AC
                </label>
                <select
                  id="scanner-dynamic-protocol"
                  value={dynamicProtocol}
                  onChange={(e) => setDynamicProtocol(e.target.value)}
                  className="w-full h-11 rounded-xl border border-slate-300 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 px-3 text-xs sm:text-sm font-semibold text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
                >
                  {DYNAMIC_IR_PROTOCOL_OPTIONS.map((opt) => (
                    <option key={opt.protocol} value={opt.protocol}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-zinc-400">
                  <span className="font-semibold text-slate-700 dark:text-zinc-200">
                    {selectedDynamicOpt.brand}
                  </span>
                  <span className="font-mono">
                    {selectedDynamicOpt.protocol} · {selectedDynamicOpt.bits}-bit
                  </span>
                </div>
              </div>

              {primaryAppliance && (
                <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/70 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="text-[10px] uppercase tracking-wider font-semibold text-slate-400 dark:text-zinc-500 block">
                      Unit Aktif
                    </span>
                    <span className="font-bold text-slate-900 dark:text-zinc-100 truncate block">
                      {primaryAppliance.name}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] font-bold rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400 px-2 py-1 shrink-0">
                    {primaryAppliance.protocol}
                  </span>
                </div>
              )}
            </div>

            <div className="space-y-2.5 pt-2">
              <motion.button
                whileTap={{ scale: 0.98 }}
                type="button"
                disabled={!activeNodeId || isApplyingDynamic}
                onClick={() => void dispatchDynamicControl(undefined, true)}
                className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-2xl bg-sky-500 hover:bg-sky-400 text-white px-4 text-xs sm:text-sm font-bold shadow-sm shadow-sky-500/20 disabled:opacity-50 transition-colors"
              >
                {isApplyingDynamic ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Send className="w-4 h-4" />
                )}
                <span>Terapkan Protokol</span>
              </motion.button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleConfirmProfileForSave({
                      id: `prof-dyn-${selectedDynamicOpt.protocol.toLowerCase()}`,
                      brand: selectedDynamicOpt.brand,
                      protocol: selectedDynamicOpt.protocol,
                      modelSeries: selectedDynamicOpt.label,
                      bits: selectedDynamicOpt.bits,
                      sampleHex: '0x0',
                      notes: `Dinamis ${selectedDynamicOpt.protocol}`,
                    })
                  }
                  className="h-9 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:border-sky-500/50 px-3 text-xs font-semibold text-slate-700 dark:text-zinc-200 transition-colors"
                >
                  + Simpan AC
                </button>
                <button
                  type="button"
                  onClick={() => setShowJsonPreview((v) => !v)}
                  className="h-9 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:border-sky-500/50 px-3 text-xs font-semibold text-slate-700 dark:text-zinc-200 transition-colors"
                >
                  <Code2 className="w-3.5 h-3.5 text-sky-500" />
                  <span>{showJsonPreview ? 'Tutup JSON' : 'Payload JSON'}</span>
                </button>
              </div>
            </div>
          </section>

          {/* Right Panel: Live AC Test Controls (Power, 17-30°C, Mode, Fan, Swing) */}
          <section className="lg:col-span-7 rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-5 space-y-4 shadow-sm flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-zinc-50 truncate">
                    Kontrol Uji
                  </h3>
                  <span className="rounded-lg bg-sky-500/10 border border-sky-500/20 px-2 py-0.5 font-mono text-[11px] font-bold text-sky-600 dark:text-sky-400 shrink-0">
                    set_ac · {dynamicProtocol}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={!activeNodeId || isApplyingDynamic}
                  onClick={() => {
                    const next = !dynPower;
                    setDynPower(next);
                    void dispatchDynamicControl({ power: next }, false);
                  }}
                  className={`h-9 inline-flex items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition-all disabled:opacity-50 ${
                    dynPower
                      ? 'bg-emerald-500 text-zinc-950 shadow-sm shadow-emerald-500/25'
                      : 'bg-slate-200 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300'
                  }`}
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>{dynPower ? 'ON' : 'OFF'}</span>
                </button>
              </div>

              {/* Suhu 17-30°C */}
              <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/70 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700 dark:text-zinc-300">
                    Suhu <span className="font-mono font-normal text-slate-400">17–30°C</span>
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Turunkan suhu tes"
                      disabled={!activeNodeId || isApplyingDynamic || dynTemp <= 17}
                      onClick={() => {
                        const next = Math.max(17, dynTemp - 1);
                        setDynTemp(next);
                        setDynPower(true);
                        void dispatchDynamicControl({ power: true, temp: next }, false);
                      }}
                      className="w-8 h-8 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex items-center justify-center text-slate-700 dark:text-zinc-200 disabled:opacity-40"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-zinc-50 w-12 text-center">
                      {dynTemp}°C
                    </span>
                    <button
                      type="button"
                      aria-label="Naikkan suhu tes"
                      disabled={!activeNodeId || isApplyingDynamic || dynTemp >= 30}
                      onClick={() => {
                        const next = Math.min(30, dynTemp + 1);
                        setDynTemp(next);
                        setDynPower(true);
                        void dispatchDynamicControl({ power: true, temp: next }, false);
                      }}
                      className="w-8 h-8 rounded-lg border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 flex items-center justify-center text-slate-700 dark:text-zinc-200 disabled:opacity-40"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  <span className="text-[11px] font-mono text-slate-500">17°</span>
                  <input
                    type="range"
                    aria-label="Geser suhu protokol dinamis"
                    min={17}
                    max={30}
                    step={1}
                    value={dynTemp}
                    onChange={(e) => setDynTemp(Number(e.target.value))}
                    onMouseUp={() =>
                      void dispatchDynamicControl(
                        { power: true, temp: dynTemp },
                        false
                      )
                    }
                    onTouchEnd={() =>
                      void dispatchDynamicControl(
                        { power: true, temp: dynTemp },
                        false
                      )
                    }
                    className="w-full h-2 accent-sky-500 cursor-pointer"
                  />
                  <span className="text-[11px] font-mono text-slate-500">30°</span>
                </div>
              </div>

              {/* Mode & Fan Speed Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <span className="text-xs font-bold text-slate-700 dark:text-zinc-300">
                    Mode
                  </span>
                  <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-zinc-950 border border-slate-200/70 dark:border-zinc-800">
                    {(
                      [
                        { id: 'cool', label: 'Cool', icon: Snowflake },
                        { id: 'dry', label: 'Dry', icon: Droplets },
                        { id: 'fan', label: 'Fan', icon: Fan },
                        { id: 'auto', label: 'Auto', icon: Sparkles },
                      ] as const
                    ).map((m) => {
                      const Icon = m.icon;
                      const active = dynMode === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          disabled={!activeNodeId || isApplyingDynamic}
                          onClick={() => {
                            setDynMode(m.id);
                            setDynPower(true);
                            void dispatchDynamicControl(
                              { power: true, mode: m.id },
                              false
                            );
                          }}
                          className={`h-9 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-colors ${
                            active
                              ? 'bg-sky-500 text-white shadow-2xs'
                              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                          }`}
                        >
                          <Icon className="w-3 h-3 shrink-0" />
                          <span>{m.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-xs font-bold text-slate-700 dark:text-zinc-300">
                    Fan Speed
                  </span>
                  <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-zinc-950 border border-slate-200/70 dark:border-zinc-800">
                    {(
                      [
                        { id: 'auto', label: 'Auto' },
                        { id: 'low', label: 'Low' },
                        { id: 'med', label: 'Med' },
                        { id: 'high', label: 'High' },
                      ] as const
                    ).map((f) => {
                      const active = dynFan === f.id;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          disabled={!activeNodeId || isApplyingDynamic}
                          onClick={() => {
                            setDynFan(f.id);
                            setDynPower(true);
                            void dispatchDynamicControl(
                              { power: true, fan: f.id },
                              false
                            );
                          }}
                          className={`h-9 rounded-lg text-[11px] font-bold transition-colors ${
                            active
                              ? 'bg-sky-500 text-white shadow-2xs'
                              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                          }`}
                        >
                          {f.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Swing Toggle */}
              <div className="flex items-center justify-between rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/70 px-3.5 py-2.5">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-zinc-200">
                  <ArrowUpDown className="w-4 h-4 text-sky-500" />
                  <span>Swing Louver</span>
                </div>
                <button
                  type="button"
                  disabled={!activeNodeId || isApplyingDynamic}
                  onClick={() => {
                    const next = !dynSwing;
                    setDynSwing(next);
                    void dispatchDynamicControl({ swing: next }, false);
                  }}
                  className={`h-8 rounded-xl px-3.5 text-xs font-bold transition-colors ${
                    dynSwing
                      ? 'bg-sky-500 text-white'
                      : 'bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300'
                  }`}
                >
                  {dynSwing ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            {showJsonPreview && (
              <pre className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-950 text-sky-300 p-3.5 text-[11px] font-mono overflow-x-auto leading-relaxed">
                {JSON.stringify(dynamicPayloadPreview, null, 2)}
              </pre>
            )}

            {dynamicFeedback && (
              <p className="text-xs font-medium text-sky-600 dark:text-sky-400 bg-sky-500/10 border border-sky-500/20 rounded-xl px-3 py-2">
                {dynamicFeedback}
              </p>
            )}
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* METODE 2: LEARNING / SCAN REMOTE ASLI (SENSOR D6 + ir_learned_codes) */}
      {/* ================================================================= */}
      {activeMethod === 'ir_remote' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Card Radar Penerima IR D6 */}
          <section className="lg:col-span-5 rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-6 flex flex-col items-center justify-center shadow-sm relative overflow-hidden">
            <div className="relative w-36 h-36 flex items-center justify-center">
              {isListeningIr ? (
                <>
                  <div className="absolute inset-1 rounded-full border border-dashed border-emerald-500/35" />
                  <motion.div
                    animate={{ rotate: 360 }}
                    transition={{
                      duration: 3,
                      repeat: Infinity,
                      ease: 'linear',
                    }}
                    className="absolute inset-2 rounded-full bg-conic from-emerald-500/25 via-emerald-500/5 to-transparent"
                  />
                  <motion.div
                    animate={{ scale: [0.65, 1.35], opacity: [0.7, 0] }}
                    transition={{
                      duration: 2.2,
                      repeat: Infinity,
                      ease: 'easeOut',
                    }}
                    className="absolute w-28 h-28 rounded-full border-2 border-emerald-400/60 bg-emerald-500/10"
                  />
                </>
              ) : (
                <div className="absolute w-28 h-28 rounded-full border border-sky-500/25 bg-sky-500/5" />
              )}

              <div
                className={`relative z-10 w-16 h-16 rounded-full flex items-center justify-center shadow-lg ${
                  isListeningIr
                    ? 'bg-emerald-500 text-zinc-950 shadow-emerald-500/30'
                    : 'bg-sky-500 text-white shadow-sky-500/30'
                }`}
              >
                <Radio className="w-7 h-7" />
              </div>
            </div>

            <div className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 px-3 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
              <span
                className={`w-2 h-2 rounded-full ${
                  isListeningIr ? 'bg-emerald-500 animate-ping' : 'bg-sky-500'
                }`}
              />
              <span>
                {isListeningIr ? 'Learning D6 Aktif' : 'Sensor D6 Siap'}
              </span>
            </div>

            <p className="mt-2.5 text-sm font-bold text-slate-900 dark:text-zinc-100 text-center font-mono">
              {latestNodeIrCapture
                ? `${latestNodeIrCapture.protocol} · ${latestNodeIrCapture.bits}-bit`
                : 'D6 (GPIO 12) · VS1838B'}
            </p>

            <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
              <span className="rounded-lg bg-slate-100 dark:bg-zinc-800/80 px-2 py-0.5">
                1. Aktifkan
              </span>
              <span>→</span>
              <span className="rounded-lg bg-slate-100 dark:bg-zinc-800/80 px-2 py-0.5">
                2. Arahkan Remote
              </span>
              <span>→</span>
              <span className="rounded-lg bg-slate-100 dark:bg-zinc-800/80 px-2 py-0.5">
                3. Tekan Power
              </span>
            </div>

            <button
              type="button"
              disabled={!activeNodeId || isActivatingLearn}
              onClick={() => void handleActivateHardwareLearn()}
              className="mt-4 w-full h-11 inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 text-xs sm:text-sm font-bold disabled:opacity-45 transition-colors shadow-sm shadow-emerald-500/20"
            >
              {isActivatingLearn ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Radio className="w-4 h-4" />
              )}
              <span>Aktifkan Learning D6</span>
            </button>

            {learnFeedback && (
              <p className="mt-3 text-[11px] text-center font-medium text-emerald-600 dark:text-emerald-400">
                {learnFeedback}
              </p>
            )}
          </section>

          {/* Card Riwayat Hasil Scan Asli (Supabase ir_learned_codes) */}
          <section className="lg:col-span-7 rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-5 space-y-3.5 shadow-sm flex flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-zinc-50 truncate">
                    Hasil Scan D6 ({nodeLearnedCodes.length})
                  </h3>
                  <span className="rounded-lg bg-slate-100 dark:bg-zinc-800 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-600 dark:text-zinc-300 shrink-0">
                    ir_learned_codes
                  </span>
                </div>

                {onRefreshSync && (
                  <button
                    type="button"
                    disabled={isRefreshingCodes}
                    onClick={() => void handleRefreshLearnedCodes()}
                    className="h-8 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 px-3 text-xs font-semibold text-slate-700 dark:text-zinc-200"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 text-emerald-500 ${
                        isRefreshingCodes ? 'animate-spin' : ''
                      }`}
                    />
                    <span>Muat Ulang</span>
                  </button>
                )}
              </div>

              {nodeLearnedCodes.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-950/60 p-8 text-center space-y-2">
                  <Radio className="w-6 h-6 text-slate-400 mx-auto" />
                  <p className="text-xs font-bold text-slate-700 dark:text-zinc-200">
                    Belum Ada Sinyal
                  </p>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-zinc-400">
                    learn_ir → Sensor D6 → ir_learned_codes
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                  {nodeLearnedCodes.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950/70 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-2 py-0.5">
                            {item.protocol}
                          </span>
                          <span className="text-xs font-mono font-semibold text-slate-700 dark:text-zinc-200">
                            {item.bits}-bit
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                            {formatLastSeenLabel(item.createdAt, nowMs)}
                          </span>
                        </div>
                        {item.rawHex && (
                          <p className="text-[11px] font-mono text-slate-500 dark:text-zinc-400 truncate">
                            {item.rawHex}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isSendingTest}
                          onClick={() => void handleTestLearnedCode(item)}
                          className="h-8 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-sky-500/50 px-3 text-xs font-bold text-slate-700 dark:text-zinc-200 transition-colors"
                        >
                          Uji
                        </button>
                        <button
                          type="button"
                          onClick={() => handleUseRealCapturedIr(item)}
                          className="h-8 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 px-3 text-xs font-bold transition-colors"
                        >
                          Pakai
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* METODE 3: UJI & SCAN OTOMATIS MEREK (BRUTEFORCE + test_ir)        */}
      {/* ================================================================= */}
      {activeMethod === 'smart_bruteforce' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Card Pilih Merek AC */}
          <section className="lg:col-span-6 rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-5 space-y-3 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-zinc-50">
                Merek AC ({filteredBrands.length})
              </h3>
              <div className="relative w-full sm:w-48">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={brandSearchQuery}
                  onChange={(e) => setBrandSearchQuery(e.target.value)}
                  placeholder="Cari merek..."
                  className="w-full h-8 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 pl-8 pr-2.5 text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-72 overflow-y-auto pr-1">
              {filteredBrands.map((brand) => {
                const active = selectedBrand === brand;
                return (
                  <button
                    key={brand}
                    type="button"
                    onClick={() => {
                      setSelectedBrand(brand);
                      setBruteforceIndex(0);
                      setLastFiredSignalText('');
                    }}
                    className={`min-h-[40px] rounded-xl px-3 text-xs font-bold border transition-all truncate ${
                      active
                        ? 'border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400 ring-1 ring-amber-500'
                        : 'border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 text-slate-700 dark:text-zinc-300 hover:border-amber-500/40'
                    }`}
                  >
                    {brand}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Card Pengujian Kandidat Protokol */}
          <section className="lg:col-span-6 rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-5 space-y-4 shadow-sm flex flex-col justify-between">
            {activeBruteforceProfile && (
              <>
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-mono text-xs text-amber-600 dark:text-amber-400 font-bold">
                        {bruteforceIndex + 1}/{brandCandidates.length} ·{' '}
                        {activeBruteforceProfile.protocol} ·{' '}
                        {activeBruteforceProfile.bits}-bit
                      </span>
                      <h3 className="text-base font-bold text-slate-900 dark:text-zinc-100 mt-0.5 truncate">
                        {selectedBrand} #{bruteforceIndex + 1}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5 truncate">
                        {activeBruteforceProfile.modelSeries}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={bruteforceIndex === 0}
                        onClick={() =>
                          setBruteforceIndex((i) => Math.max(0, i - 1))
                        }
                        className="h-8 rounded-xl border border-slate-300 dark:border-zinc-700 px-2.5 text-xs font-semibold disabled:opacity-40"
                      >
                        Prev
                      </button>
                      <button
                        type="button"
                        disabled={bruteforceIndex >= brandCandidates.length - 1}
                        onClick={() =>
                          setBruteforceIndex((i) =>
                            Math.min(brandCandidates.length - 1, i + 1)
                          )
                        }
                        className="h-8 rounded-xl border border-slate-300 dark:border-zinc-700 px-2.5 text-xs font-semibold disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>

                  <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full bg-amber-500 transition-all duration-300"
                      style={{
                        width: `${
                          ((bruteforceIndex + 1) /
                            Math.max(1, brandCandidates.length)) *
                          100
                        }%`,
                      }}
                    />
                  </div>
                </div>

                <div className="space-y-2.5 pt-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <motion.button
                      whileTap={{ scale: 0.96 }}
                      type="button"
                      disabled={!activeNodeId || isSendingTest}
                      onClick={() =>
                        void handleSendBruteforceTest(activeBruteforceProfile)
                      }
                      className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-300 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 hover:border-amber-500/60 px-4 text-xs font-bold text-slate-800 dark:text-zinc-100 disabled:opacity-45"
                    >
                      {isSendingTest ? (
                        <Loader2 className="w-4 h-4 text-amber-500 animate-spin" />
                      ) : (
                        <Zap className="w-4 h-4 text-amber-500" />
                      )}
                      <span>Tes Nyala</span>
                    </motion.button>

                    <motion.button
                      whileTap={{ scale: 0.96 }}
                      type="button"
                      onClick={() =>
                        handleConfirmProfileForSave(activeBruteforceProfile)
                      }
                      className="min-h-[44px] inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 px-4 text-xs sm:text-sm font-bold shadow-sm shadow-emerald-500/20"
                    >
                      <Volume2 className="w-4 h-4" />
                      <span>AC Respon</span>
                    </motion.button>
                  </div>

                  {onTriggerTestIrHardware && (
                    <button
                      type="button"
                      disabled={!activeNodeId || isTriggeringTestIr}
                      onClick={() => void handleTriggerHardwareTestIr()}
                      className="w-full h-9 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:border-sky-500/50 text-xs font-semibold text-slate-700 dark:text-zinc-200 disabled:opacity-45 transition-colors"
                    >
                      {isTriggeringTestIr ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-500" />
                      ) : (
                        <Cpu className="w-3.5 h-3.5 text-sky-500" />
                      )}
                      <span>Tes IR D2 (test_ir)</span>
                    </button>
                  )}

                  {lastFiredSignalText && (
                    <p className="text-xs font-medium text-amber-600 dark:text-amber-400">
                      {lastFiredSignalText}
                    </p>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {/* LIVE ANTREAN PERINTAH SUPABASE (device_commands) */}
      <section className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 p-4 sm:p-5 space-y-3 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-sky-500" />
            <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-zinc-50">
              Antrean Perintah
            </h2>
            <span className="rounded-lg bg-slate-100 dark:bg-zinc-800 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-600 dark:text-zinc-300">
              device_commands
            </span>
          </div>
          <span className="text-[11px] font-mono text-slate-500 dark:text-zinc-400">
            Poll 3 dtk
          </span>
        </div>

        {recentScannerCommands.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            Belum ada antrean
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
                    {cmd.actionSummary}
                  </p>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-zinc-400 truncate">
                    {cmd.payload?.protocol || 'IR'} ·{' '}
                    {formatTimeHHMMSS(cmd.createdAt)}
                  </p>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase shrink-0 ${
                    cmd.status === 'executed'
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25'
                      : cmd.status === 'pending'
                      ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/25'
                      : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/25'
                  }`}
                >
                  {cmd.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* POPUP MODAL: Simpan Profil Perangkat AC */}
      {detectedProfile && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-save-detected-ac"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 backdrop-blur-sm p-4"
        >
          <section className="w-full max-w-md rounded-3xl border border-slate-200/90 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 space-y-5 shadow-2xl">
            <div className="flex flex-col items-center text-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-500 flex items-center justify-center shadow-sm">
                <CheckCircle2 className="w-6 h-6" />
              </div>

              <div className="space-y-1">
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-mono font-bold text-emerald-600 dark:text-emerald-400">
                  {detectedProfile.brand} · {detectedProfile.protocol} ·{' '}
                  {detectedProfile.bits}-bit
                </span>
                <h2
                  id="modal-save-detected-ac"
                  className="text-lg font-bold text-slate-900 dark:text-zinc-50"
                >
                  Simpan AC Baru
                </h2>
              </div>
            </div>

            {/* Panel Uji Cepat */}
            <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800/90 bg-slate-50/80 dark:bg-zinc-950/70 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-600 dark:text-zinc-400">
                  Tes Cepat
                </span>
                <span className="font-mono font-bold text-slate-900 dark:text-zinc-100">
                  {testTempState}°C
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={!activeNodeId || isSendingTest}
                  onClick={() => {
                    const next = !testPowerState;
                    setTestPowerState(next);
                    void handleFireTestCommand(
                      next ? 'Power ON' : 'Power OFF',
                      next,
                      testTempState
                    );
                  }}
                  className={`h-10 inline-flex items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-bold transition-colors disabled:opacity-45 ${
                    testPowerState
                      ? 'bg-emerald-500 text-zinc-950 shadow-xs'
                      : 'bg-slate-200 dark:bg-zinc-800 text-slate-700 dark:text-zinc-200'
                  }`}
                >
                  <Power className="w-3.5 h-3.5" />
                  <span>{testPowerState ? 'ON' : 'OFF'}</span>
                </button>

                <button
                  type="button"
                  disabled={!activeNodeId || isSendingTest}
                  onClick={() => {
                    const next = Math.max(17, testTempState - 1);
                    setTestTempState(next);
                    setTestPowerState(true);
                    void handleFireTestCommand(`Suhu ${next}°C`, true, next);
                  }}
                  className="h-10 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-sky-500/50 px-2.5 text-xs font-bold text-slate-700 dark:text-zinc-200 disabled:opacity-45 transition-colors"
                >
                  - 1°C
                </button>

                <button
                  type="button"
                  disabled={!activeNodeId || isSendingTest}
                  onClick={() => {
                    const next = Math.min(30, testTempState + 1);
                    setTestTempState(next);
                    setTestPowerState(true);
                    void handleFireTestCommand(`Suhu ${next}°C`, true, next);
                  }}
                  className="h-10 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-sky-500/50 px-2.5 text-xs font-bold text-slate-700 dark:text-zinc-200 disabled:opacity-45 transition-colors"
                >
                  + 1°C
                </button>
              </div>

              {testFeedback && (
                <p className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400 text-center pt-0.5">
                  {testFeedback}
                </p>
              )}
            </div>

            {samePinCollision && (
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3 flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                <p>
                  Duplikat protokol dengan <strong>{samePinCollision.name}</strong>
                </p>
              </div>
            )}

            <form onSubmit={handleSubmitNewAppliance} className="space-y-4">
              <div className="space-y-2">
                <label
                  htmlFor="new-appliance-name"
                  className="block text-xs font-bold text-slate-700 dark:text-zinc-300"
                >
                  Nama Perangkat AC
                </label>
                <input
                  id="new-appliance-name"
                  type="text"
                  value={applianceName}
                  onChange={(e) => {
                    setApplianceName(e.target.value);
                    if (nameError) setNameError('');
                  }}
                  placeholder="Contoh: AC Kamar Utama"
                  className="w-full h-11 rounded-xl border border-slate-300 dark:border-zinc-700 bg-slate-50 dark:bg-zinc-950 px-3.5 text-sm font-medium text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />

                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {[
                    `AC ${detectedProfile.brand} Kamar`,
                    `AC ${detectedProfile.brand} Ruang Tamu`,
                    `AC ${detectedProfile.brand} Kerja`,
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setApplianceName(preset);
                        setNameError('');
                      }}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                        applianceName === preset
                          ? 'bg-sky-500 text-white'
                          : 'bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                {nameError && (
                  <p className="text-xs font-medium text-rose-500">
                    {nameError}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => setDetectedProfile(null)}
                  className="h-11 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 hover:bg-slate-100 dark:hover:bg-zinc-800 px-4 text-xs sm:text-sm font-bold text-slate-700 dark:text-zinc-300 transition-colors"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="h-11 rounded-xl bg-sky-500 hover:bg-sky-400 text-white px-4 text-xs sm:text-sm font-bold transition-colors shadow-sm shadow-sky-500/20"
                >
                  Simpan AC
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
