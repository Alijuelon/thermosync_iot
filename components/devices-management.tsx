'use client';

import React, { useState } from 'react';
import {
  Copy,
  Check,
  RefreshCw,
  Plus,
  Trash2,
  Edit3,
  Code,
  ShieldCheck,
  Wifi,
  WifiOff,
  Terminal,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  Cable,
  Eye,
  EyeOff,
  Download,
  Globe,
} from 'lucide-react';
import {
  isEsp32Online,
  formatLastSeenLabel,
  evaluateRssiStatus,
  maskDeviceToken,
  getIrChannelInfo,
  getActiveChannelsForHub,
  detectSamePinBrandCollision,
  IR_PROTOCOL_CATALOG,
  IR_OUTPUT_CHANNELS,
  formatFriendlyDeviceName,
  type ESP32Node,
  type ACAppliance,
  type IrTxPin,
} from '@/lib/iot-engine';
import {
  generateEsp32FirmwareCode,
  ESP8266_WIRING_GUIDE,
  SUPABASE_SQL_SCHEMA,
} from '@/lib/firmware-template';
import { getDefaultEspApiUrl } from '@/lib/api-client';

interface DevicesManagementProps {
  esp32Nodes: ESP32Node[];
  appliances: ACAppliance[];
  nowMs: number;
  onRegenerateToken: (esp32Id: string) => void;
  onAddEsp32Node: (params: {
    name: string;
    roomLabel: string;
    macAddress: string;
    ipAddress: string;
  }) => void;
  onUpdateEsp32Node: (
    esp32Id: string,
    updates: {
      name: string;
      roomLabel: string;
      macAddress: string;
      ipAddress: string;
    }
  ) => void;
  onDeleteEsp32Node: (esp32Id: string) => void;
  onUpdateAppliance: (
    applianceId: string,
    updates: {
      name: string;
      esp32Id: string;
      brand?: string;
      protocol: string;
      protocolBits?: number;
      irTxPin: IrTxPin;
    }
  ) => void;
  onDeleteAppliance: (applianceId: string) => void;
}

export function DevicesManagement({
  esp32Nodes,
  appliances,
  nowMs,
  onAddEsp32Node,
  onUpdateEsp32Node,
  onDeleteEsp32Node,
  onUpdateAppliance,
  onDeleteAppliance,
}: DevicesManagementProps) {
  const [expandedHubIds, setExpandedHubIds] = useState<Record<string, boolean>>(
    () => Object.fromEntries(esp32Nodes.map((node) => [node.id, true]))
  );

  const [confirmDeleteHubId, setConfirmDeleteHubId] = useState<string | null>(
    null
  );
  const [confirmDeleteApplianceId, setConfirmDeleteApplianceId] = useState<
    string | null
  >(null);
  const [firmwareModalNode, setFirmwareModalNode] = useState<ESP32Node | null>(
    null
  );
  const [firmwareTab, setFirmwareTab] = useState<'cpp' | 'wiring' | 'sql'>('cpp');
  const [copiedCode, setCopiedCode] = useState<boolean>(false);
  const [customApiEndpoint, setCustomApiEndpoint] = useState<string>('');

  // Unified Add / Edit Hub Modal state
  const [hubModalMode, setHubModalMode] = useState<'add' | 'edit' | null>(null);
  const [editingHubId, setEditingHubId] = useState<string | null>(null);
  const [hubFormName, setHubFormName] = useState<string>('');
  const [hubFormRoom, setHubFormRoom] = useState<string>('');
  const [hubFormMac, setHubFormMac] = useState<string>('');
  const [hubFormIp, setHubFormIp] = useState<string>('');
  const [hubFormError, setHubFormError] = useState<string>('');

  // Edit AC Modal state
  const [acModalMode, setAcModalMode] = useState<'edit' | null>(null);
  const [editingApplianceId, setEditingApplianceId] = useState<string | null>(
    null
  );
  const [formAcName, setFormAcName] = useState<string>('');
  const [formAcEsp32Id, setFormAcEsp32Id] = useState<string>('');
  const [formAcProfileId, setFormAcProfileId] = useState<string>(
    IR_PROTOCOL_CATALOG[0].id
  );
  const [formAcIrTxPin, setFormAcIrTxPin] = useState<IrTxPin>(23);
  const [acFormError, setAcFormError] = useState<string>('');

  const toggleHubAccordion = (hubId: string) => {
    setExpandedHubIds((prev) => ({
      ...prev,
      [hubId]: !(prev[hubId] ?? true),
    }));
  };

  const openAddHubModal = () => {
    setHubModalMode('add');
    setEditingHubId(null);
    setHubFormName('');
    setHubFormRoom('');
    setHubFormMac('');
    setHubFormIp('');
    setHubFormError('');
  };

  const openEditHubModal = (node: ESP32Node) => {
    setHubModalMode('edit');
    setEditingHubId(node.id);
    setHubFormName(node.name);
    setHubFormRoom(node.roomLabel);
    setHubFormMac(node.macAddress);
    setHubFormIp(node.ipAddress);
    setHubFormError('');
  };

  const handleHubFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!hubFormName.trim() || !hubFormRoom.trim()) {
      setHubFormError('Nama perangkat & area ruangan wajib diisi.');
      return;
    }
    if (hubModalMode === 'add') {
      onAddEsp32Node({
        name: hubFormName.trim(),
        roomLabel: hubFormRoom.trim(),
        macAddress: hubFormMac.trim(),
        ipAddress: hubFormIp.trim(),
      });
    } else if (hubModalMode === 'edit' && editingHubId) {
      onUpdateEsp32Node(editingHubId, {
        name: hubFormName.trim(),
        roomLabel: hubFormRoom.trim(),
        macAddress: hubFormMac.trim(),
        ipAddress: hubFormIp.trim(),
      });
    }
    setHubModalMode(null);
    setEditingHubId(null);
    setHubFormError('');
  };

  const openEditApplianceModal = (app: ACAppliance) => {
    setAcModalMode('edit');
    setEditingApplianceId(app.id);
    setFormAcName(app.name);
    setFormAcEsp32Id(app.esp32Id);
    const exactMatch =
      IR_PROTOCOL_CATALOG.find(
        (p) =>
          p.brand.toLowerCase() === app.brand.toLowerCase() &&
          p.protocol === app.protocol
      ) ||
      IR_PROTOCOL_CATALOG.find((p) => p.protocol === app.protocol) ||
      IR_PROTOCOL_CATALOG[0];
    setFormAcProfileId(exactMatch.id);
    setFormAcIrTxPin(app.irTxPin || 23);
    setAcFormError('');
  };

  const selectedProtoProfile =
    IR_PROTOCOL_CATALOG.find((p) => p.id === formAcProfileId) ||
    IR_PROTOCOL_CATALOG[0];

  const formCollisionAppliance =
    acModalMode && formAcEsp32Id
      ? detectSamePinBrandCollision(appliances, {
          esp32Id: formAcEsp32Id,
          brand: selectedProtoProfile.brand,
          protocol: selectedProtoProfile.protocol,
          irTxPin: formAcIrTxPin,
          excludeApplianceId: editingApplianceId || undefined,
        })
      : null;

  const selectedChannelOption = getIrChannelInfo(formAcIrTxPin);

  const handleSaveApplianceForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formAcName.trim()) {
      setAcFormError('Nama perangkat AC wajib diisi.');
      return;
    }
    if (acModalMode === 'edit' && editingApplianceId) {
      onUpdateAppliance(editingApplianceId, {
        name: formAcName.trim(),
        esp32Id: formAcEsp32Id,
        brand: selectedProtoProfile.brand,
        protocol: selectedProtoProfile.protocol,
        protocolBits: selectedProtoProfile.bits,
        irTxPin: formAcIrTxPin,
      });
    }
    setAcModalMode(null);
    setEditingApplianceId(null);
  };

  return (
    <div className="space-y-5">
      {/* Executive Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-50">
            Manajemen Perangkat AC
          </h1>
          <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
            {esp32Nodes.length} Area Ruangan · {appliances.length} Unit AC Terdaftar
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openAddHubModal}
            className="h-9 inline-flex items-center gap-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-white px-3 text-xs font-bold transition-colors whitespace-nowrap shrink-0 shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Tambah Area</span>
          </button>
        </div>
      </div>

      {/* Grouped Room Cards with Appliances */}
      <section className="space-y-4">
        {esp32Nodes.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-slate-300 dark:border-zinc-800 bg-white dark:bg-zinc-900/90 p-8 text-center space-y-3 shadow-sm">
            <p className="text-sm font-bold text-slate-900 dark:text-zinc-100">
              Belum ada area atau perangkat yang terdaftar
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-md mx-auto">
              Klik <strong>Tambah Area</strong> untuk mendaftarkan perangkat
              Anda dan mulai memantau ruangan serta mengontrol AC.
            </p>
            <button
              type="button"
              onClick={openAddHubModal}
              className="h-9 inline-flex items-center gap-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-white px-4 text-xs font-bold shadow-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Tambah Area Pertama</span>
            </button>
          </div>
        ) : (
          esp32Nodes.map((node) => {
          const online = isEsp32Online(node.lastSeen, nowMs);
          const hubAppliances = appliances.filter((a) => a.esp32Id === node.id);
          const isExpanded = expandedHubIds[node.id] ?? true;
          const cleanNodeName = formatFriendlyDeviceName(node.name);

          return (
            <div
              key={node.id}
              className="rounded-3xl border border-slate-200/80 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/90 overflow-hidden shadow-sm"
            >
              {/* Accordion Header Bar (CSS selector 1) */}
              <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/50 dark:bg-zinc-900/60">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => toggleHubAccordion(node.id)}
                    aria-expanded={isExpanded}
                    aria-label={`Toggle daftar perangkat ${cleanNodeName}`}
                    className="w-9 h-9 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 flex items-center justify-center text-slate-700 dark:text-zinc-200 shrink-0 shadow-2xs"
                  >
                    {isExpanded ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                  </button>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-bold text-slate-900 dark:text-zinc-50 truncate">
                        {cleanNodeName}
                      </h2>
                      <span className="rounded-full bg-slate-200/70 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300 px-2.5 py-0.5 text-[11px] font-semibold">
                        {hubAppliances.length} Unit AC
                      </span>
                    </div>
                  </div>
                </div>

                {/* Room Actions */}
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <span
                    title="Status sinkron otomatis dengan heartbeat ESP8266"
                    className={`h-8 inline-flex items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold border ${
                      online
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                        : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {online ? (
                      <Wifi className="w-3.5 h-3.5" />
                    ) : (
                      <WifiOff className="w-3.5 h-3.5" />
                    )}
                    <span>{online ? 'Online' : 'Offline'}</span>
                  </span>

                  <button
                    type="button"
                    onClick={() => {
                      setFirmwareTab('cpp');
                      setCustomApiEndpoint(getDefaultEspApiUrl() || '');
                      setFirmwareModalNode(node);
                    }}
                    className="h-8 inline-flex items-center gap-1 rounded-xl border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 px-2.5 text-xs font-semibold text-sky-700 dark:text-sky-300"
                    title="Lihat Kode Firmware ESP8266 (.ino)"
                  >
                    <Code className="w-3.5 h-3.5" />
                    <span>Firmware (.ino)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => openEditHubModal(node)}
                    className="h-8 inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-2.5 text-xs font-semibold text-slate-700 dark:text-zinc-200"
                    title="Ubah Nama Area"
                  >
                    <Edit3 className="w-3.5 h-3.5 text-sky-500" />
                    <span>Edit</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setConfirmDeleteHubId(node.id)}
                    className="h-8 inline-flex items-center gap-1 rounded-xl border border-rose-500/30 bg-rose-500/10 px-2.5 text-xs font-semibold text-rose-600 dark:text-rose-400"
                    title="Hapus Area"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Hapus</span>
                  </button>
                </div>
              </div>

              {/* Expanded Body */}
              {isExpanded && (
                <div className="p-4 sm:p-5 border-t border-slate-200/70 dark:border-zinc-800/80 space-y-4">
                  {/* Confirm Delete Hub Banner */}
                  {confirmDeleteHubId === node.id && (
                    <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs flex flex-wrap items-center justify-between gap-2">
                      <span className="text-rose-800 dark:text-rose-200 font-medium">
                        Hapus <strong>{cleanNodeName}</strong> beserta{' '}
                        {hubAppliances.length} unit AC di dalamnya?
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteEsp32Node(node.id);
                            setConfirmDeleteHubId(null);
                          }}
                          className="rounded-lg bg-rose-600 text-white px-3 py-1 font-bold"
                        >
                          Ya, Hapus
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteHubId(null)}
                          className="rounded-lg border border-slate-300 dark:border-zinc-700 px-3 py-1 font-medium"
                        >
                          Batal
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Live Hardware Telemetry Metadata Strip */}
                  {(() => {
                    const rssiInfo = evaluateRssiStatus(node.rssi);
                    return (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px rounded-2xl overflow-hidden bg-slate-200/80 dark:bg-zinc-800/80 border border-slate-200/70 dark:border-zinc-800">
                        <div className="bg-slate-50 dark:bg-zinc-950 px-3.5 py-2.5 flex flex-col gap-0.5">
                          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                            Status Koneksi
                          </span>
                          <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                            {online ? 'Terhubung' : 'Terputus'} ·{' '}
                            {formatLastSeenLabel(node.lastSeen, nowMs)}
                          </span>
                        </div>
                        <div className="bg-slate-50 dark:bg-zinc-950 px-3.5 py-2.5 flex flex-col gap-0.5">
                          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                            Jaringan WiFi
                          </span>
                          <span className="text-xs font-mono font-semibold text-slate-900 dark:text-zinc-100 truncate">
                            {node.wifiSsid || 'Menunggu SSID'}
                            {typeof node.rssi === 'number'
                              ? ` (${node.rssi} dBm · ${rssiInfo.label})`
                              : ''}
                          </span>
                        </div>
                        <div className="bg-slate-50 dark:bg-zinc-950 px-3.5 py-2.5 flex flex-col gap-0.5">
                          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                            Alamat IP Lokal
                          </span>
                          <span className="text-xs font-mono font-semibold text-slate-900 dark:text-zinc-100 truncate">
                            {node.ipAddress || '0.0.0.0'}
                          </span>
                        </div>
                        <div className="bg-slate-50 dark:bg-zinc-950 px-3.5 py-2.5 flex flex-col gap-0.5">
                          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                            Suhu &amp; Daya Listrik
                          </span>
                          <span className="text-xs font-mono font-semibold text-slate-900 dark:text-zinc-100 truncate">
                            {node.temperature > 0 || node.humidity > 0
                              ? `${node.temperature.toFixed(1)}°C · ${Math.round(node.humidity)}%`
                              : 'Menunggu sensor'}
                            {node.pzem && node.pzem.voltage !== null && node.pzem.power !== null
                              ? ` · ${node.pzem.voltage.toFixed(1)}V · ${node.pzem.power.toFixed(1)}W`
                              : ''}
                          </span>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Simplified AC Units Grid (CSS selector 4 & 5) */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-600 dark:text-zinc-400">
                        Daftar Unit AC ({hubAppliances.length})
                      </span>
                    </div>

                    {hubAppliances.length === 0 ? (
                      <div className="rounded-2xl border border-dashed border-slate-300 dark:border-zinc-800 p-4 text-center text-xs text-slate-500">
                        Belum ada perangkat AC di area ini. Gunakan menu Scanner untuk menambahkan AC.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {hubAppliances.map((app) => {
                          const chInfo = getIrChannelInfo(app.irTxPin);
                          const isConfirmingDeleteAc =
                            confirmDeleteApplianceId === app.id;
                          return (
                            <div
                              key={app.id}
                              className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-slate-50/70 dark:bg-zinc-950 p-3.5 flex flex-col justify-between gap-3"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="text-sm font-bold text-slate-900 dark:text-zinc-100 truncate">
                                    {app.name}
                                  </p>
                                  <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                                    Merek {app.brand}
                                  </p>
                                </div>

                                <span className="rounded-lg bg-sky-500/10 border border-sky-500/20 text-sky-600 dark:text-sky-400 px-2 py-0.5 text-[11px] font-semibold shrink-0">
                                  {chInfo.shortBadge}
                                </span>
                              </div>

                              {isConfirmingDeleteAc ? (
                                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-rose-800 dark:text-rose-200 font-semibold">
                                    Hapus <strong>{app.name}</strong>?
                                  </span>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onDeleteAppliance(app.id);
                                        setConfirmDeleteApplianceId(null);
                                      }}
                                      className="h-7 rounded-lg bg-rose-600 hover:bg-rose-500 text-white px-2.5 font-bold"
                                    >
                                      Ya, Hapus
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConfirmDeleteApplianceId(null)
                                      }
                                      className="h-7 rounded-lg border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 font-medium"
                                    >
                                      Batal
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="flex items-center justify-between pt-2.5 border-t border-slate-200/70 dark:border-zinc-800/80">
                                  <span className="text-xs font-semibold text-slate-600 dark:text-zinc-300">
                                    {app.state.power ? 'Menyala' : 'Mati'} ·{' '}
                                    {app.state.temp}°C · Mode{' '}
                                    {app.state.mode.toUpperCase()}
                                  </span>

                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => openEditApplianceModal(app)}
                                      className="h-8 inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs font-semibold text-slate-700 dark:text-zinc-200"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                      <span>Edit</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConfirmDeleteApplianceId(app.id)
                                      }
                                      aria-label={`Hapus ${app.name}`}
                                      className="h-8 inline-flex items-center gap-1 rounded-xl border border-rose-500/30 bg-rose-500/10 px-2.5 text-xs font-semibold text-rose-600 dark:text-rose-400"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                      <span>Hapus</span>
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        }))}
      </section>

      {/* Modal: Add / Edit Smart Hub */}
      {hubModalMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-hub-form-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-md rounded-3xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4 shadow-xl">
            <h3
              id="modal-hub-form-title"
              className="text-lg font-bold text-slate-900 dark:text-zinc-50"
            >
              {hubModalMode === 'add'
                ? 'Tambah Perangkat Baru'
                : 'Ubah Nama & Info Perangkat'}
            </h3>
            <form onSubmit={handleHubFormSubmit} className="space-y-3">
              <div>
                <label
                  htmlFor="hub-name-input"
                  className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Nama Perangkat
                </label>
                <input
                  id="hub-name-input"
                  type="text"
                  value={hubFormName}
                  onChange={(e) => setHubFormName(e.target.value)}
                  placeholder="Perangkat — Lantai 3"
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor="hub-room-input"
                  className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Area / Ruangan
                </label>
                <input
                  id="hub-room-input"
                  type="text"
                  value={hubFormRoom}
                  onChange={(e) => setHubFormRoom(e.target.value)}
                  placeholder="Ruang Keluarga • Lantai 3"
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="hub-mac-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    MAC Address (Opsional)
                  </label>
                  <input
                    id="hub-mac-input"
                    type="text"
                    value={hubFormMac}
                    onChange={(e) => setHubFormMac(e.target.value)}
                    placeholder="Otomatis dari perangkat"
                    className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs font-mono"
                  />
                </div>
                <div>
                  <label
                    htmlFor="hub-ip-input"
                    className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1"
                  >
                    IP Lokal (Opsional)
                  </label>
                  <input
                    id="hub-ip-input"
                    type="text"
                    value={hubFormIp}
                    onChange={(e) => setHubFormIp(e.target.value)}
                    placeholder="Otomatis dari perangkat"
                    className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-xs font-mono"
                  />
                </div>
              </div>
              {hubFormError && (
                <p className="text-xs text-rose-500 font-medium">
                  {hubFormError}
                </p>
              )}
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setHubModalMode(null);
                    setEditingHubId(null);
                  }}
                  className="min-h-[40px] rounded-xl border border-slate-300 dark:border-zinc-700 px-4 text-xs font-semibold"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="min-h-[40px] rounded-xl bg-sky-500 hover:bg-sky-400 text-white px-4 text-xs font-bold"
                >
                  Simpan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Add / Edit Appliance with IR Output Channel & Collision Warning */}
      {acModalMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-ac-form-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-md rounded-3xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4 shadow-xl">
            <h3
              id="modal-ac-form-title"
              className="text-lg font-bold text-slate-900 dark:text-zinc-50"
            >
              Edit Perangkat AC
            </h3>
            <form onSubmit={handleSaveApplianceForm} className="space-y-3">
              <div>
                <label
                  htmlFor="form-ac-name"
                  className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Nama AC
                </label>
                <input
                  id="form-ac-name"
                  type="text"
                  value={formAcName}
                  onChange={(e) => {
                    setFormAcName(e.target.value);
                    if (acFormError) setAcFormError('');
                  }}
                  placeholder="Contoh: AC Ruang Meeting 2"
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
                />
              </div>

              <div>
                <label
                  htmlFor="form-ac-hub"
                  className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Perangkat Area
                </label>
                <select
                  id="form-ac-hub"
                  value={formAcEsp32Id}
                  onChange={(e) => setFormAcEsp32Id(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm"
                >
                  {esp32Nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {formatFriendlyDeviceName(n.name)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="form-ac-protocol"
                  className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1"
                >
                  Merek &amp; Protokol IR
                </label>
                <select
                  id="form-ac-protocol"
                  value={formAcProfileId}
                  onChange={(e) => setFormAcProfileId(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm font-mono"
                >
                  {IR_PROTOCOL_CATALOG.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.brand} — {p.protocol} ({p.bits}-bit)
                    </option>
                  ))}
                </select>
              </div>

              {/* IR Output Channel */}
              <div>
                <label
                  htmlFor="form-ac-ir-pin"
                  className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1 flex items-center gap-1.5"
                >
                  <Cable className="w-3.5 h-3.5 text-sky-500" />
                  <span>Pemetaan Pin IR TX (ir_tx_pin)</span>
                </label>
                <select
                  id="form-ac-ir-pin"
                  value={formAcIrTxPin}
                  onChange={(e) =>
                    setFormAcIrTxPin(Number(e.target.value) as IrTxPin)
                  }
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3 text-sm font-mono"
                >
                  {IR_OUTPUT_CHANNELS.map((ch) => (
                    <option key={ch.gpioPin} value={ch.gpioPin}>
                      {ch.label} — {ch.role}
                    </option>
                  ))}
                </select>
              </div>

              {/* Non-blocking warning if same brand/protocol on same channel */}
              {formCollisionAppliance && (
                <div
                  role="alert"
                  className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-200"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">
                    Peringatan: Sudah ada AC bermerek{' '}
                    <strong>{formCollisionAppliance.brand}</strong> (
                    {formCollisionAppliance.name}) pada{' '}
                    <strong>{selectedChannelOption.label}</strong>. Mengontrol
                    AC ini mungkin ikut memicu AC tersebut jika berada dalam
                    satu jangkauan IR. Pertimbangkan menggunakan Channel
                    berbeda.
                  </p>
                </div>
              )}

              {acFormError && (
                <p className="text-xs text-rose-500 font-medium">
                  {acFormError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setAcModalMode(null);
                    setEditingApplianceId(null);
                  }}
                  className="min-h-[40px] rounded-xl border border-slate-300 dark:border-zinc-700 px-4 text-xs font-semibold"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="min-h-[40px] rounded-xl bg-sky-500 hover:bg-sky-400 text-white px-4 text-xs font-bold"
                >
                  Simpan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: System Configuration */}
      {firmwareModalNode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-firmware-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-3xl rounded-3xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5 space-y-4 shadow-2xl max-h-[88vh] flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3
                id="modal-firmware-title"
                className="text-base font-bold text-slate-900 dark:text-zinc-50"
              >
                Firmware &amp; Rangkaian ESP8266 —{' '}
                {firmwareModalNode.name.replace(/^Smart Hub\s*[—-]\s*/i, '')}
              </h3>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setFirmwareTab('cpp')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                    firmwareTab === 'cpp'
                      ? 'bg-sky-500 text-white'
                      : 'bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300'
                  }`}
                >
                  Firmware ESP8266 (.ino)
                </button>
                <button
                  type="button"
                  onClick={() => setFirmwareTab('wiring')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                    firmwareTab === 'wiring'
                      ? 'bg-sky-500 text-white'
                      : 'bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300'
                  }`}
                >
                  Rangkaian Kabel (Wiring)
                </button>
                <button
                  type="button"
                  onClick={() => setFirmwareTab('sql')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                    firmwareTab === 'sql'
                      ? 'bg-sky-500 text-white'
                      : 'bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300'
                  }`}
                >
                  Database Schema (.sql)
                </button>
              </div>
            </div>

            {firmwareTab === 'cpp' && (
              <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 p-3 space-y-1.5">
                <label
                  htmlFor="firmware-api-url-input"
                  className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-300"
                >
                  <Globe className="w-3.5 h-3.5 text-sky-500" />
                  <span>URL Endpoint Flask API / Next.js (NEXTJS_API_URL)</span>
                </label>
                <input
                  id="firmware-api-url-input"
                  type="url"
                  value={customApiEndpoint}
                  onChange={(e) => setCustomApiEndpoint(e.target.value)}
                  placeholder="https://api-flask-anda.onrender.com/api/esp"
                  className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-mono text-slate-900 dark:text-zinc-100"
                />
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  Isi dengan URL server Python Flask Anda diakhiri <code className="font-mono">/api/esp</code> (contoh: <code className="font-mono">http://192.168.1.10:5000/api/esp</code> atau domain hosting Flask).
                </p>
              </div>
            )}

            <div className="relative flex-1 overflow-y-auto rounded-2xl bg-zinc-950 border border-zinc-800 p-3.5">
              {(() => {
                const resolvedEndpoint = customApiEndpoint.trim()
                  ? customApiEndpoint.trim().endsWith('/api/esp')
                    ? customApiEndpoint.trim()
                    : `${customApiEndpoint.trim().replace(/\/+$/, '')}/api/esp`
                  : getDefaultEspApiUrl();

                const currentText =
                  firmwareTab === 'cpp'
                    ? generateEsp32FirmwareCode({
                        nodeId: firmwareModalNode.id,
                        esp32Name: firmwareModalNode.name,
                        deviceToken: firmwareModalNode.deviceToken,
                        apiEndpoint: resolvedEndpoint,
                      })
                    : firmwareTab === 'wiring'
                      ? ESP8266_WIRING_GUIDE
                      : SUPABASE_SQL_SCHEMA;

                const handleCopy = () => {
                  if (typeof navigator !== 'undefined' && navigator.clipboard) {
                    navigator.clipboard.writeText(currentText).catch(() => {
                      const ta = document.createElement('textarea');
                      ta.value = currentText;
                      ta.style.position = 'fixed';
                      ta.style.opacity = '0';
                      document.body.appendChild(ta);
                      ta.select();
                      document.execCommand('copy');
                      document.body.removeChild(ta);
                    });
                  }
                  setCopiedCode(true);
                  setTimeout(() => setCopiedCode(false), 2000);
                };

                const handleDownload = () => {
                  const blob = new Blob([currentText], {
                    type: 'text/plain;charset=utf-8',
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download =
                    firmwareTab === 'cpp'
                      ? 'Control_AC_ESP.ino'
                      : firmwareTab === 'wiring'
                        ? 'Wiring_ESP8266.txt'
                        : 'Supabase_Schema.sql';
                  document.body.appendChild(a);
                  a.click();
                  document.body.removeChild(a);
                  URL.revokeObjectURL(url);
                };

                return (
                  <>
                    <div className="sticky top-2 float-right flex items-center gap-1.5 z-10">
                      <button
                        type="button"
                        onClick={handleDownload}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white px-3 py-1.5 text-xs font-medium"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Unduh</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleCopy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 px-3 py-1.5 text-xs font-medium"
                      >
                        {copiedCode ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Tersalin</span>
                          </>
                        ) : (
                          <>
                            <Code className="w-3.5 h-3.5" />
                            <span>Salin</span>
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="text-[11px] font-mono text-emerald-400 whitespace-pre-wrap leading-relaxed">
                      {currentText}
                    </pre>
                  </>
                );
              })()}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setFirmwareModalNode(null)}
                className="min-h-[40px] rounded-xl bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-900 px-5 text-xs font-bold"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
