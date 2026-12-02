'use client';

import React, { useState, useMemo } from 'react';
import {
  Search,
  Radio,
  Globe,
  Scan,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Trash2,
  Thermometer,
  Droplets,
  Zap,
  Activity,
  BarChart3,
} from 'lucide-react';
import {
  formatTimeHHMMSS,
  formatFriendlyDeviceName,
  formatFriendlyCommandSummary,
  type DeviceCommand,
  type CommandSource,
  type TelemetryHistoryRecord,
} from '@/lib/iot-engine';

export type HistoryCategoryTab = 'dht' | 'pzem' | 'commands';

interface HistoryActivityViewProps {
  commands: DeviceCommand[];
  telemetryHistoryLogs?: TelemetryHistoryRecord[];
  onClearHistory: () => void;
}

function formatDateTimeWib(isoString: string): { date: string; time: string } {
  const ts = new Date(isoString).getTime();
  if (!Number.isFinite(ts)) return { date: '-', time: '--:--' };
  const wib = new Date(ts + 7 * 3600 * 1000);
  const dd = String(wib.getUTCDate()).padStart(2, '0');
  const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = wib.getUTCFullYear();
  const hh = String(wib.getUTCHours()).padStart(2, '0');
  const min = String(wib.getUTCMinutes()).padStart(2, '0');
  const sec = String(wib.getUTCSeconds()).padStart(2, '0');
  return {
    date: `${dd}/${mm}/${yyyy}`,
    time: `${hh}:${min}:${sec}`,
  };
}

export function HistoryActivityView({
  commands,
  telemetryHistoryLogs = [],
  onClearHistory,
}: HistoryActivityViewProps) {
  const [activeCategory, setActiveCategory] =
    useState<HistoryCategoryTab>('dht');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | CommandSource>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // 1. Historical DHT22 Records (where temperature or humidity exists)
  const dhtRecords = useMemo(
    () =>
      telemetryHistoryLogs.filter(
        (r) =>
          (r.temperature !== null && r.temperature > 0) ||
          (r.humidity !== null && r.humidity > 0)
      ),
    [telemetryHistoryLogs]
  );

  // 2. Historical PZEM-004T Electrical Records (where voltage, power, or energy exists)
  const pzemRecords = useMemo(
    () =>
      telemetryHistoryLogs.filter(
        (r) =>
          (r.voltage !== null && r.voltage > 0) ||
          (r.power !== null && r.power >= 0) ||
          (r.energy !== null && r.energy > 0)
      ),
    [telemetryHistoryLogs]
  );

  // 3. Filtered Command Records
  const filteredCommands = useMemo(
    () =>
      commands.filter((cmd) => {
        const matchesSource =
          sourceFilter === 'ALL' || cmd.source === sourceFilter;
        const matchesQuery =
          !searchQuery.trim() ||
          cmd.applianceName.toLowerCase().includes(searchQuery.toLowerCase()) ||
          cmd.esp32Name.toLowerCase().includes(searchQuery.toLowerCase()) ||
          cmd.actionSummary.toLowerCase().includes(searchQuery.toLowerCase()) ||
          cmd.payload.protocol
            .toLowerCase()
            .includes(searchQuery.toLowerCase());
        return matchesSource && matchesQuery;
      }),
    [commands, sourceFilter, searchQuery]
  );

  // Summary statistics for DHT22
  const dhtStats = useMemo(() => {
    const temps = dhtRecords
      .map((r) => r.temperature)
      .filter((t): t is number => t !== null && t > 0);
    const hums = dhtRecords
      .map((r) => r.humidity)
      .filter((h): h is number => h !== null && h > 0);
    const avgTemp =
      temps.length > 0
        ? temps.reduce((acc, v) => acc + v, 0) / temps.length
        : 0;
    const minTemp = temps.length > 0 ? Math.min(...temps) : 0;
    const maxTemp = temps.length > 0 ? Math.max(...temps) : 0;
    const avgHum =
      hums.length > 0 ? hums.reduce((acc, v) => acc + v, 0) / hums.length : 0;
    return { avgTemp, minTemp, maxTemp, avgHum, count: dhtRecords.length };
  }, [dhtRecords]);

  // Summary statistics for PZEM-004T
  const pzemStats = useMemo(() => {
    const voltages = pzemRecords
      .map((r) => r.voltage)
      .filter((v): v is number => v !== null && v > 0);
    const powers = pzemRecords
      .map((r) => r.power)
      .filter((p): p is number => p !== null && p >= 0);
    const currents = pzemRecords
      .map((r) => r.current)
      .filter((c): c is number => c !== null && c >= 0);
    const energies = pzemRecords
      .map((r) => r.energy)
      .filter((e): e is number => e !== null && e >= 0);

    const avgVoltage =
      voltages.length > 0
        ? voltages.reduce((acc, v) => acc + v, 0) / voltages.length
        : 0;
    const maxPower = powers.length > 0 ? Math.max(...powers) : 0;
    const avgCurrent =
      currents.length > 0
        ? currents.reduce((acc, v) => acc + v, 0) / currents.length
        : 0;
    const latestEnergy = energies.length > 0 ? energies[0] : 0;

    return {
      avgVoltage,
      maxPower,
      avgCurrent,
      latestEnergy,
      count: pzemRecords.length,
    };
  }, [pzemRecords]);

  // Command distribution statistics for Kontrol AC chart
  const commandStats = useMemo(() => {
    const webCount = commands.filter((c) => c.source === 'Web').length;
    const scannerCount = commands.filter((c) => c.source === 'Scanner').length;
    const remoteCount = commands.filter(
      (c) => c.source === 'Remote Fisik'
    ).length;
    const executedCount = commands.filter(
      (c) => c.status === 'executed'
    ).length;
    return {
      total: commands.length,
      webCount,
      scannerCount,
      remoteCount,
      executedCount,
    };
  }, [commands]);

  // Chronological points (oldest -> newest, up to 20 points) for charts
  const dhtChartPoints = useMemo(
    () => [...dhtRecords].slice(0, 20).reverse(),
    [dhtRecords]
  );

  const pzemChartPoints = useMemo(
    () => [...pzemRecords].slice(0, 20).reverse(),
    [pzemRecords]
  );

  return (
    <div className="space-y-5">
      {/* Header & Category Selector Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-zinc-50">
            Riwayat &amp; Grafik Data
          </h1>
          <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
            Arsip historis sensor suhu, monitoring listrik AC, dan log perintah
            perangkat
          </p>
        </div>

        {/* 3 Category Tabs */}
        <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => setActiveCategory('dht')}
            className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold transition-colors whitespace-nowrap ${
              activeCategory === 'dht'
                ? 'bg-white dark:bg-zinc-800 text-sky-600 dark:text-sky-400 shadow-xs'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <Thermometer className="w-3.5 h-3.5 shrink-0" />
            <span>Suhu &amp; Udara ({dhtRecords.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveCategory('pzem')}
            className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold transition-colors whitespace-nowrap ${
              activeCategory === 'pzem'
                ? 'bg-white dark:bg-zinc-800 text-amber-600 dark:text-amber-400 shadow-xs'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <Zap className="w-3.5 h-3.5 shrink-0" />
            <span>Listrik AC ({pzemRecords.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveCategory('commands')}
            className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold transition-colors whitespace-nowrap ${
              activeCategory === 'commands'
                ? 'bg-white dark:bg-zinc-800 text-emerald-600 dark:text-emerald-400 shadow-xs'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            <Activity className="w-3.5 h-3.5 shrink-0" />
            <span>Kontrol AC ({commands.length})</span>
          </button>
        </div>
      </div>

      {/* =====================================================================
          KATEGORI 1: RIWAYAT SUHU & KELEMBAPAN (DHT22) + GRAFIK TREN
         ===================================================================== */}
      {activeCategory === 'dht' && (
        <div className="space-y-4">
          {/* Summary Metric Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
                <span>Rata-rata Suhu</span>
                <Thermometer className="w-4 h-4 text-sky-500" />
              </div>
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-zinc-50 mt-1">
                {dhtStats.count > 0 ? `${dhtStats.avgTemp.toFixed(1)}°C` : '--°C'}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
                <span>Rentang Suhu (Min–Max)</span>
                <BarChart3 className="w-4 h-4 text-sky-500" />
              </div>
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-zinc-50 mt-1">
                {dhtStats.count > 0
                  ? `${dhtStats.minTemp.toFixed(1)}° – ${dhtStats.maxTemp.toFixed(1)}°C`
                  : '--'}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
                <span>Rata-rata Kelembapan</span>
                <Droplets className="w-4 h-4 text-emerald-500" />
              </div>
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-zinc-50 mt-1">
                {dhtStats.count > 0 ? `${dhtStats.avgHum.toFixed(1)}%` : '--%'}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
                <span>Total Rekaman Sensor</span>
                <Clock className="w-4 h-4 text-slate-400" />
              </div>
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-zinc-50 mt-1">
                {dhtStats.count} Data
              </p>
            </div>
          </div>

          {/* Grafik Tren Suhu & Kelembapan */}
          <div className="rounded-3xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 sm:p-5 space-y-3 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-zinc-50">
                  Grafik Riwayat Suhu (°C) &amp; Kelembapan (%)
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  {dhtChartPoints.length} titik pembacaan sensor terakhir dari
                  database
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs font-semibold">
                <span className="inline-flex items-center gap-1.5 text-sky-600 dark:text-sky-400">
                  <span className="w-2.5 h-2.5 rounded-full bg-sky-500" />
                  <span>Suhu (°C)</span>
                </span>
                <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                  <span>Kelembapan (%)</span>
                </span>
              </div>
            </div>

            {dhtChartPoints.length < 2 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 dark:border-zinc-800 p-8 text-center text-xs text-slate-500">
                Belum cukup titik data historis suhu untuk membentuk grafik tren.
              </div>
            ) : (
              <DhtDualTrendChart points={dhtChartPoints} />
            )}
          </div>

          {/* Tabel Riwayat Sensor Suhu & Kelembapan */}
          <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-950/60 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700 dark:text-zinc-200">
                Log Riwayat Sensor Suhu &amp; Kelembapan ({dhtRecords.length})
              </span>
            </div>

            {dhtRecords.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Belum ada riwayat pembacaan sensor suhu &amp; kelembapan di
                database.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-zinc-800 text-slate-500 dark:text-zinc-400 bg-slate-50/40 dark:bg-zinc-950/40">
                      <th className="py-2.5 px-4 font-semibold">
                        Tanggal &amp; Waktu (WIB)
                      </th>
                      <th className="py-2.5 px-4 font-semibold">Suhu Ruangan</th>
                      <th className="py-2.5 px-4 font-semibold">Kelembapan</th>
                      <th className="py-2.5 px-4 font-semibold">Status AC</th>
                      <th className="py-2.5 px-4 font-semibold text-right">
                        Sinyal WiFi
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-zinc-800 font-mono tabular-nums">
                    {dhtRecords.map((rec) => {
                      const dt = formatDateTimeWib(rec.createdAt);
                      return (
                        <tr
                          key={rec.id}
                          className="hover:bg-slate-50/80 dark:hover:bg-zinc-800/40"
                        >
                          <td className="py-2.5 px-4 text-slate-600 dark:text-zinc-300 whitespace-nowrap">
                            <span className="font-semibold text-slate-900 dark:text-zinc-100">
                              {dt.time}
                            </span>{' '}
                            <span className="text-slate-400">· {dt.date}</span>
                          </td>
                          <td className="py-2.5 px-4 font-bold text-sky-600 dark:text-sky-400">
                            {rec.temperature !== null
                              ? `${rec.temperature.toFixed(1)}°C`
                              : '--'}
                          </td>
                          <td className="py-2.5 px-4 font-bold text-emerald-600 dark:text-emerald-400">
                            {rec.humidity !== null
                              ? `${rec.humidity.toFixed(1)}%`
                              : '--'}
                          </td>
                          <td className="py-2.5 px-4 text-slate-600 dark:text-zinc-300">
                            {rec.acPower ? 'ON' : 'OFF'}
                            {rec.acTemp ? ` · ${rec.acTemp}°C` : ''}
                            {rec.acMode ? ` · ${rec.acMode.toUpperCase()}` : ''}
                          </td>
                          <td className="py-2.5 px-4 text-right text-slate-500">
                            {rec.rssi !== null ? `${rec.rssi} dBm` : '--'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =====================================================================
          KATEGORI 2: RIWAYAT MONITORING LISTRIK AC (PZEM-004T) + GRAFIK TREN
         ===================================================================== */}
      {activeCategory === 'pzem' && (
        <div className="space-y-4">
          {/* Summary Metric Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
                <span>Daya Tertinggi</span>
                <Zap className="w-4 h-4 text-amber-500" />
              </div>
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-zinc-50 mt-1">
                {pzemStats.count > 0
                  ? `${pzemStats.maxPower.toFixed(1)} W`
                  : '-- W'}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
                <span>Rata-rata Tegangan</span>
                <Activity className="w-4 h-4 text-indigo-500" />
              </div>
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-zinc-50 mt-1">
                {pzemStats.count > 0
                  ? `${pzemStats.avgVoltage.toFixed(1)} V`
                  : '-- V'}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
                <span>Rata-rata Arus</span>
                <BarChart3 className="w-4 h-4 text-sky-500" />
              </div>
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-zinc-50 mt-1">
                {pzemStats.count > 0
                  ? `${pzemStats.avgCurrent.toFixed(3)} A`
                  : '-- A'}
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4">
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
                <span>Akumulasi Energi</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              </div>
              <p className="text-xl sm:text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-zinc-50 mt-1">
                {pzemStats.count > 0
                  ? `${pzemStats.latestEnergy.toFixed(3)} kWh`
                  : '-- kWh'}
              </p>
            </div>
          </div>

          {/* Grafik Tren Daya & Tegangan Listrik AC */}
          <div className="rounded-3xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 sm:p-5 space-y-3 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-zinc-50">
                  Grafik Riwayat Daya Listrik (W) &amp; Tegangan AC (V)
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  {pzemChartPoints.length} titik pembacaan modul listrik terakhir
                  dari database
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs font-semibold">
                <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
                  <span>Daya Aktif (W)</span>
                </span>
                <span className="inline-flex items-center gap-1.5 text-indigo-600 dark:text-indigo-400">
                  <span className="w-2.5 h-2.5 rounded-full bg-indigo-500" />
                  <span>Tegangan (V)</span>
                </span>
              </div>
            </div>

            {pzemChartPoints.length < 2 ? (
              <div className="rounded-2xl border border-dashed border-slate-200 dark:border-zinc-800 p-8 text-center text-xs text-slate-500">
                Belum cukup titik data historis listrik AC untuk membentuk
                grafik tren.
              </div>
            ) : (
              <PzemDualTrendChart points={pzemChartPoints} />
            )}
          </div>

          {/* Tabel Riwayat Monitoring Listrik AC */}
          <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-950/60 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-700 dark:text-zinc-200">
                Log Riwayat Monitoring Listrik AC ({pzemRecords.length})
              </span>
            </div>

            {pzemRecords.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Belum ada riwayat pembacaan sensor listrik AC di database.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-zinc-800 text-slate-500 dark:text-zinc-400 bg-slate-50/40 dark:bg-zinc-950/40">
                      <th className="py-2.5 px-4 font-semibold">
                        Tanggal &amp; Waktu (WIB)
                      </th>
                      <th className="py-2.5 px-4 font-semibold">Tegangan</th>
                      <th className="py-2.5 px-4 font-semibold">Arus</th>
                      <th className="py-2.5 px-4 font-semibold">Daya Aktif</th>
                      <th className="py-2.5 px-4 font-semibold">Energi</th>
                      <th className="py-2.5 px-4 font-semibold text-right">
                        Frekuensi / PF
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-zinc-800 font-mono tabular-nums">
                    {pzemRecords.map((rec) => {
                      const dt = formatDateTimeWib(rec.createdAt);
                      return (
                        <tr
                          key={rec.id}
                          className="hover:bg-slate-50/80 dark:hover:bg-zinc-800/40"
                        >
                          <td className="py-2.5 px-4 text-slate-600 dark:text-zinc-300 whitespace-nowrap">
                            <span className="font-semibold text-slate-900 dark:text-zinc-100">
                              {dt.time}
                            </span>{' '}
                            <span className="text-slate-400">· {dt.date}</span>
                          </td>
                          <td className="py-2.5 px-4 font-bold text-indigo-600 dark:text-indigo-400">
                            {rec.voltage !== null
                              ? `${rec.voltage.toFixed(1)} V`
                              : '--'}
                          </td>
                          <td className="py-2.5 px-4 text-slate-700 dark:text-zinc-200">
                            {rec.current !== null
                              ? `${rec.current.toFixed(3)} A`
                              : '--'}
                          </td>
                          <td className="py-2.5 px-4 font-bold text-amber-600 dark:text-amber-400">
                            {rec.power !== null
                              ? `${rec.power.toFixed(1)} W`
                              : '--'}
                          </td>
                          <td className="py-2.5 px-4 font-semibold text-emerald-600 dark:text-emerald-400">
                            {rec.energy !== null
                              ? `${rec.energy.toFixed(3)} kWh`
                              : '--'}
                          </td>
                          <td className="py-2.5 px-4 text-right text-slate-500">
                            {rec.frequency !== null
                              ? `${rec.frequency.toFixed(1)} Hz`
                              : '--'}{' '}
                            · PF {rec.pf !== null ? rec.pf.toFixed(2) : '--'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* =====================================================================
          KATEGORI 3: RIWAYAT KONTROL & PERINTAH AC + GRAFIK DISTRIBUSI
         ===================================================================== */}
      {activeCategory === 'commands' && (
        <div className="space-y-4">
          {/* Grafik Distribusi Aktivitas Kontrol AC */}
          <div className="rounded-3xl border border-slate-200/80 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 sm:p-5 space-y-4 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-zinc-50">
                  Grafik Distribusi Perintah &amp; Kontrol AC
                </h2>
                <p className="text-xs text-slate-500 dark:text-zinc-400">
                  Perbandingan aktivitas berdasarkan kanal kontrol (
                  {commandStats.executedCount} terkirim dari{' '}
                  {commandStats.total} perintah)
                </p>
              </div>
              {commands.length > 0 && (
                <button
                  type="button"
                  onClick={onClearHistory}
                  className="h-9 inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 px-3 text-xs font-semibold text-slate-600 dark:text-zinc-300 hover:border-rose-500/40 hover:text-rose-600 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                  <span>Hapus Log Kontrol</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {[
                {
                  label: 'Kontrol Web / Remote',
                  count: commandStats.webCount,
                  color: 'bg-emerald-500',
                  textColor: 'text-emerald-600 dark:text-emerald-400',
                },
                {
                  label: 'Scanner & Uji Sinyal',
                  count: commandStats.scannerCount,
                  color: 'bg-amber-500',
                  textColor: 'text-amber-600 dark:text-amber-400',
                },
                {
                  label: 'Remote Fisik',
                  count: commandStats.remoteCount,
                  color: 'bg-sky-500',
                  textColor: 'text-sky-600 dark:text-sky-400',
                },
              ].map((item) => {
                const pct =
                  commandStats.total > 0
                    ? Math.round((item.count / commandStats.total) * 100)
                    : 0;
                return (
                  <div
                    key={item.label}
                    className="rounded-2xl border border-slate-200/70 dark:border-zinc-800 bg-slate-50/60 dark:bg-zinc-950 p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700 dark:text-zinc-300">
                        {item.label}
                      </span>
                      <span
                        className={`font-mono font-bold tabular-nums ${item.textColor}`}
                      >
                        {item.count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-zinc-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${item.color} transition-all`}
                        style={{ width: `${Math.max(pct, item.count > 0 ? 6 : 0)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Filters & Search */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800">
              {(
                [
                  { id: 'ALL', label: 'Semua' },
                  { id: 'Web', label: 'Web' },
                  { id: 'Remote Fisik', label: 'Remote' },
                  { id: 'Scanner', label: 'Scanner' },
                ] as { id: 'ALL' | CommandSource; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSourceFilter(tab.id)}
                  className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                    sourceFilter === tab.id
                      ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-zinc-50 shadow-sm'
                      : 'text-slate-600 dark:text-zinc-400'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Cari riwayat perintah AC"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari perangkat / protokol..."
                className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 pl-9 pr-3.5 text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
          </div>

          {/* Empty State or Command List */}
          {filteredCommands.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-8 text-center">
              <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                Belum ada riwayat aktivitas kontrol
              </p>
            </div>
          ) : (
            <>
              {/* Mobile List Cards (< md) */}
              <div className="grid grid-cols-1 gap-2.5 md:hidden">
                {filteredCommands.map((cmd) => (
                  <div
                    key={cmd.id}
                    className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 font-bold text-slate-900 dark:text-zinc-100">
                        {cmd.source === 'Remote Fisik' && (
                          <Radio className="w-3.5 h-3.5 text-sky-500" />
                        )}
                        {cmd.source === 'Web' && (
                          <Globe className="w-3.5 h-3.5 text-emerald-500" />
                        )}
                        {cmd.source === 'Scanner' && (
                          <Scan className="w-3.5 h-3.5 text-amber-500" />
                        )}
                        <span>
                          {formatFriendlyDeviceName(cmd.applianceName)}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {formatTimeHHMMSS(cmd.createdAt)}
                      </span>
                    </div>

                    <p className="text-xs font-mono text-slate-600 dark:text-zinc-300">
                      {formatFriendlyCommandSummary(cmd.actionSummary)}
                    </p>

                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 pt-1 border-t border-slate-100 dark:border-zinc-800">
                      <span>{cmd.source}</span>
                      <span className="font-semibold text-emerald-600 dark:text-emerald-400 uppercase">
                        {cmd.status === 'executed'
                          ? 'Terkirim'
                          : cmd.status === 'pending'
                          ? 'Menunggu'
                          : cmd.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table (>= md) */}
              <div className="hidden md:block rounded-2xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-zinc-800 text-xs text-slate-500 dark:text-zinc-400 bg-slate-50/60 dark:bg-zinc-950/60">
                      <th className="py-3 px-4 font-semibold">Waktu</th>
                      <th className="py-3 px-4 font-semibold">Sumber</th>
                      <th className="py-3 px-4 font-semibold">Perangkat</th>
                      <th className="py-3 px-4 font-semibold">Perintah</th>
                      <th className="py-3 px-4 font-semibold text-right">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-zinc-800 text-xs">
                    {filteredCommands.map((cmd) => (
                      <tr
                        key={cmd.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-zinc-800/40 transition-colors"
                      >
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-zinc-400 whitespace-nowrap">
                          {formatTimeHHMMSS(cmd.createdAt)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-zinc-200">
                            {cmd.source === 'Remote Fisik' && (
                              <Radio className="w-3.5 h-3.5 text-sky-500" />
                            )}
                            {cmd.source === 'Web' && (
                              <Globe className="w-3.5 h-3.5 text-emerald-500" />
                            )}
                            {cmd.source === 'Scanner' && (
                              <Scan className="w-3.5 h-3.5 text-amber-500" />
                            )}
                            <span>{cmd.source}</span>
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900 dark:text-zinc-100">
                            {formatFriendlyDeviceName(cmd.applianceName)}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                            {formatFriendlyDeviceName(cmd.esp32Name)}
                          </p>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-700 dark:text-zinc-300">
                          {formatFriendlyCommandSummary(cmd.actionSummary)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                          {cmd.status === 'executed' && (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>
                                OK {cmd.latencyMs ? `(${cmd.latencyMs}ms)` : ''}
                              </span>
                            </span>
                          )}
                          {cmd.status === 'pending' && (
                            <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400 font-semibold">
                              <Clock className="w-3.5 h-3.5" />
                              <span>Pending</span>
                            </span>
                          )}
                          {(cmd.status === 'failed' ||
                            cmd.status === 'timeout') && (
                            <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-semibold">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Timeout</span>
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* ============================================================================
   SVG CHART 1: Dual Trend Chart for DHT22 (Temperature °C & Humidity %)
   ============================================================================ */
function DhtDualTrendChart({ points }: { points: TelemetryHistoryRecord[] }) {
  const width = 760;
  const height = 180;
  const padLeft = 36;
  const padRight = 36;
  const padTop = 20;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const temps = points.map((p) => p.temperature ?? 25);
  const hums = points.map((p) => p.humidity ?? 60);

  const minT = Math.floor(Math.min(...temps) - 1);
  const maxT = Math.ceil(Math.max(...temps) + 1);
  const rangeT = Math.max(1, maxT - minT);

  const minH = Math.max(0, Math.floor(Math.min(...hums) - 3));
  const maxH = Math.min(100, Math.ceil(Math.max(...hums) + 3));
  const rangeH = Math.max(1, maxH - minH);

  const getX = (idx: number) =>
    padLeft + (idx / Math.max(1, points.length - 1)) * plotW;
  const getTempY = (val: number) =>
    padTop + plotH - ((val - minT) / rangeT) * plotH;
  const getHumY = (val: number) =>
    padTop + plotH - ((val - minH) / rangeH) * plotH;

  const tempPath = points
    .map(
      (p, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getTempY(
          p.temperature ?? 25
        ).toFixed(1)}`
    )
    .join(' ');

  const humPath = points
    .map(
      (p, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getHumY(
          p.humidity ?? 60
        ).toFixed(1)}`
    )
    .join(' ');

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-44 sm:h-48 overflow-visible"
        role="img"
        aria-label="Grafik tren suhu dan kelembapan"
      >
        {/* Horizontal Grid Lines */}
        {[0, 0.5, 1].map((ratio) => {
          const y = padTop + ratio * plotH;
          const tVal = (maxT - ratio * rangeT).toFixed(0);
          const hVal = (maxH - ratio * rangeH).toFixed(0);
          return (
            <g key={ratio}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="currentColor"
                className="text-slate-200 dark:text-zinc-800"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-sky-600 dark:fill-sky-400 text-[10px] font-mono"
              >
                {tVal}°
              </text>
              <text
                x={width - padRight + 6}
                y={y + 3}
                textAnchor="start"
                className="fill-emerald-600 dark:fill-emerald-400 text-[10px] font-mono"
              >
                {hVal}%
              </text>
            </g>
          );
        })}

        {/* Humidity Line (Emerald) */}
        <path
          d={humPath}
          fill="none"
          stroke="#10B981"
          strokeWidth="2"
          strokeDasharray="4 2"
        />

        {/* Temperature Line (Sky Blue) */}
        <path d={tempPath} fill="none" stroke="#0EA5E9" strokeWidth="2.5" />

        {/* Points & Time Labels */}
        {points.map((p, i) => {
          const x = getX(i);
          const ty = getTempY(p.temperature ?? 25);
          const hy = getHumY(p.humidity ?? 60);
          const showLabel =
            i === 0 ||
            i === points.length - 1 ||
            i % Math.max(1, Math.floor(points.length / 5)) === 0;
          const dt = formatDateTimeWib(p.createdAt);

          return (
            <g key={p.id}>
              <circle cx={x} cy={hy} r="3" fill="#10B981" />
              <circle cx={x} cy={ty} r="3.5" fill="#0EA5E9" />
              {showLabel && (
                <text
                  x={x}
                  y={height - 6}
                  textAnchor="middle"
                  className="fill-slate-400 dark:fill-zinc-500 text-[10px] font-mono"
                >
                  {dt.time.slice(0, 5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/* ============================================================================
   SVG CHART 2: Dual Trend Chart for PZEM-004T (Power W & Voltage V)
   ============================================================================ */
function PzemDualTrendChart({ points }: { points: TelemetryHistoryRecord[] }) {
  const width = 760;
  const height = 180;
  const padLeft = 42;
  const padRight = 42;
  const padTop = 20;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const powers = points.map((p) => p.power ?? 0);
  const voltages = points.map((p) => p.voltage ?? 220);

  const minP = 0;
  const maxP = Math.max(10, Math.ceil(Math.max(...powers) * 1.15));
  const rangeP = Math.max(1, maxP - minP);

  const minV = Math.floor(Math.min(...voltages) - 5);
  const maxV = Math.ceil(Math.max(...voltages) + 5);
  const rangeV = Math.max(1, maxV - minV);

  const getX = (idx: number) =>
    padLeft + (idx / Math.max(1, points.length - 1)) * plotW;
  const getPowerY = (val: number) =>
    padTop + plotH - ((val - minP) / rangeP) * plotH;
  const getVoltY = (val: number) =>
    padTop + plotH - ((val - minV) / rangeV) * plotH;

  const powerPath = points
    .map(
      (p, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getPowerY(
          p.power ?? 0
        ).toFixed(1)}`
    )
    .join(' ');

  const voltPath = points
    .map(
      (p, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getVoltY(
          p.voltage ?? 220
        ).toFixed(1)}`
    )
    .join(' ');

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-44 sm:h-48 overflow-visible"
        role="img"
        aria-label="Grafik tren daya dan tegangan listrik AC"
      >
        {[0, 0.5, 1].map((ratio) => {
          const y = padTop + ratio * plotH;
          const pVal = (maxP - ratio * rangeP).toFixed(1);
          const vVal = (maxV - ratio * rangeV).toFixed(0);
          return (
            <g key={ratio}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="currentColor"
                className="text-slate-200 dark:text-zinc-800"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-amber-600 dark:fill-amber-400 text-[10px] font-mono"
              >
                {pVal}W
              </text>
              <text
                x={width - padRight + 6}
                y={y + 3}
                textAnchor="start"
                className="fill-indigo-600 dark:fill-indigo-400 text-[10px] font-mono"
              >
                {vVal}V
              </text>
            </g>
          );
        })}

        {/* Voltage Line (Indigo) */}
        <path
          d={voltPath}
          fill="none"
          stroke="#6366F1"
          strokeWidth="2"
          strokeDasharray="4 2"
        />

        {/* Power Line (Amber) */}
        <path d={powerPath} fill="none" stroke="#F59E0B" strokeWidth="2.5" />

        {points.map((p, i) => {
          const x = getX(i);
          const py = getPowerY(p.power ?? 0);
          const vy = getVoltY(p.voltage ?? 220);
          const showLabel =
            i === 0 ||
            i === points.length - 1 ||
            i % Math.max(1, Math.floor(points.length / 5)) === 0;
          const dt = formatDateTimeWib(p.createdAt);

          return (
            <g key={p.id}>
              <circle cx={x} cy={vy} r="3" fill="#6366F1" />
              <circle cx={x} cy={py} r="3.5" fill="#F59E0B" />
              {showLabel && (
                <text
                  x={x}
                  y={height - 6}
                  textAnchor="middle"
                  className="fill-slate-400 dark:fill-zinc-500 text-[10px] font-mono"
                >
                  {dt.time.slice(0, 5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
