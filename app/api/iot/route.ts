import { NextRequest, NextResponse } from 'next/server';
import {
  buildFullStatePayload,
  formatCommandSummary,
  hashDeviceToken,
  syncAppliancesWithLiveTelemetry,
  type ESP32Node,
  type ACAppliance,
  type DeviceCommand,
  type ACState,
} from '@/lib/iot-engine';
import {
  fetchAllFromSupabase,
  upsertNodeInSupabase,
  deleteNodeInSupabase,
  upsertApplianceInSupabase,
  deleteApplianceInSupabase,
  insertCommandInSupabase,
  insertScannerEventInSupabase,
  fetchPendingCommandsForNode,
} from '@/lib/supabase-iot-repo';
import { getSupabaseServerClient } from '@/lib/supabase';
import {
  enqueueDirectEspCommand,
  getAllLiveEspNodeSnapshots,
  getAllLiveLearnedIrCodes,
  isDirectEspCommandExecuted,
  mergeLiveMemoryNodes,
} from '@/lib/esp-command-queue';

export const dynamic = 'force-dynamic';

function extractBearerToken(req: NextRequest, fallbackToken?: string): string {
  const authHeader = req.headers.get('authorization') || '';
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }
  return fallbackToken || '';
}

export async function GET() {
  const dbSnapshot = await fetchAllFromSupabase();
  const liveSnapshots = getAllLiveEspNodeSnapshots();
  const liveLearned = getAllLiveLearnedIrCodes();

  if (dbSnapshot.schemaReady || liveSnapshots.length > 0) {
    const mergedNodes = mergeLiveMemoryNodes(dbSnapshot.esp32Nodes || []);
    const baseAppliances = dbSnapshot.appliances || [];
    const syncedAppliances = syncAppliancesWithLiveTelemetry(
      baseAppliances,
      mergedNodes
    );

    const dbLearned = dbSnapshot.learnedIrCodes || [];
    const seenIrKeys = new Set(
      dbLearned.map(
        (c) =>
          `${c.nodeId}|${c.protocol.toUpperCase()}|${c.bits}|${c.rawHex.toUpperCase()}`
      )
    );
    const mergedLearned = [...dbLearned];
    for (const liveCode of liveLearned) {
      const k = `${liveCode.nodeId}|${liveCode.protocol.toUpperCase()}|${liveCode.bits}|${liveCode.rawHex.toUpperCase()}`;
      if (!seenIrKeys.has(k)) {
        seenIrKeys.add(k);
        mergedLearned.unshift(liveCode);
      }
    }

    const liveLogs = liveSnapshots.flatMap((s) => s.recentLogs);
    const dbLogs = dbSnapshot.telemetryHistoryLogs || [];
    const mergedLogs = [...liveLogs, ...dbLogs]
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      )
      .slice(0, 60);

    return NextResponse.json({
      ok: true,
      source: 'supabase',
      supabase: {
        connected: dbSnapshot.connected,
        schemaReady: dbSnapshot.schemaReady,
      },
      timestamp: new Date().toISOString(),
      esp32Nodes: mergedNodes,
      appliances: syncedAppliances,
      commands: dbSnapshot.commands || [],
      learnedIrCodes: mergedLearned,
      telemetryHistoryLogs: mergedLogs,
    });
  }

  return NextResponse.json({
    ok: false,
    source: 'unavailable',
    supabase: {
      connected: dbSnapshot.connected,
      schemaReady: false,
      message: dbSnapshot.errorMessage,
    },
    timestamp: new Date().toISOString(),
    esp32Nodes: [],
    appliances: [],
    commands: [],
    learnedIrCodes: [],
    telemetryHistoryLogs: [],
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { action } = body;

    // 1. Queue AC IR command into Supabase for real ESP8266 execution
    if (action === 'queue_command') {
      const {
        applianceId,
        applianceSnapshot,
        nodeSnapshot,
        nextState,
        protocol: overrideProtocol,
        brand: overrideBrand,
        protocolBits: overrideBits,
        source = 'Web',
      } = body as {
        applianceId: string;
        applianceSnapshot?: ACAppliance;
        nodeSnapshot?: ESP32Node;
        nextState: Partial<ACState>;
        protocol?: string;
        brand?: string;
        protocolBits?: number;
        source?: 'Web' | 'Remote Fisik' | 'Scanner';
      };

      const dbSnapshot = await fetchAllFromSupabase();
      const baseAppliance =
        dbSnapshot.appliances?.find((a) => a.id === applianceId) ||
        applianceSnapshot;
      if (!baseAppliance) {
        return NextResponse.json(
          { error: 'Perangkat AC tidak ditemukan' },
          { status: 404 }
        );
      }

      const appliance: ACAppliance = {
        ...baseAppliance,
        protocol: overrideProtocol
          ? overrideProtocol.trim().toUpperCase()
          : baseAppliance.protocol,
        brand: overrideBrand || baseAppliance.brand,
        protocolBits:
          typeof overrideBits === 'number' && overrideBits > 0
            ? overrideBits
            : baseAppliance.protocolBits,
      };

      const esp32 =
        dbSnapshot.esp32Nodes?.find((e) => e.id === appliance.esp32Id) ||
        nodeSnapshot;
      if (!esp32) {
        return NextResponse.json(
          { error: 'Unit ESP8266 tidak ditemukan' },
          { status: 404 }
        );
      }

      const payload = buildFullStatePayload(appliance, nextState);
      const nowIso = new Date().toISOString();

      const command: DeviceCommand = {
        id: `cmd-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        esp32Id: esp32.id,
        esp32Name: esp32.name,
        applianceId: appliance.id,
        applianceName: appliance.name,
        source,
        actionSummary:
          source === 'Remote Fisik'
            ? `Remote Fisik: ${formatCommandSummary(payload)}`
            : `[${payload.protocol}] ${formatCommandSummary(payload)}`,
        payload,
        status: 'pending',
        createdAt: nowIso,
      };

      const updatedAppliance: ACAppliance = {
        ...appliance,
        state: {
          power: payload.power,
          temp: payload.temp,
          mode: payload.mode,
          fan: payload.fan,
          swing: payload.swing,
        },
        lastUpdated: nowIso,
        lastSource: source,
      };

      // Enqueue directly into Next.js API memory queue for immediate ESP8266 execution via /api/esp
      enqueueDirectEspCommand({
        id: command.id,
        nodeId: esp32.id,
        command: 'set_ac',
        payload: command.payload,
        createdAt: nowIso,
      });

      // Mark any older unexecuted pending commands for THIS remote as timeout
      try {
        const supabase = getSupabaseServerClient();
        await supabase
          .from('device_commands')
          .update({ status: 'timeout' })
          .eq('esp32_id', esp32.id)
          .eq('appliance_id', appliance.id)
          .eq('status', 'pending');
      } catch {
        // Ignore cleanup error
      }

      // Only insert pending command into device_commands first.
      // ac_appliances will be updated AFTER ESP8266 confirms status === 'executed'!
      const cmdRes = await insertCommandInSupabase(command, 'set_ac');

      return NextResponse.json({
        ok: cmdRes.ok,
        persisted: cmdRes.ok,
        error: cmdRes.error,
        command,
        appliance: updatedAppliance,
      });
    }

    // 1A. Check real-time ESP8266 execution status for a specific commandId
    if (action === 'check_command_status') {
      const { commandId, targetAppliance, markTimeout } = body as {
        commandId: string;
        targetAppliance?: ACAppliance;
        markTimeout?: boolean;
      };

      if (!commandId) {
        return NextResponse.json(
          { error: 'commandId wajib diisi' },
          { status: 400 }
        );
      }

      if (isDirectEspCommandExecuted(commandId)) {
        if (targetAppliance?.id && targetAppliance?.esp32Id) {
          await upsertApplianceInSupabase({
            ...targetAppliance,
            lastUpdated: new Date().toISOString(),
          });
        }
        return NextResponse.json({
          ok: true,
          commandId,
          status: 'executed',
          executedAt: new Date().toISOString(),
        });
      }

      const supabase = getSupabaseServerClient();
      const { data: row, error } = await supabase
        .from('device_commands')
        .select('id,status,executed_at')
        .eq('id', commandId)
        .maybeSingle();

      if (error) {
        return NextResponse.json(
          { ok: false, error: error.message, status: 'pending' },
          { status: 500 }
        );
      }

      const currentStatus = (row?.status as string) || 'pending';

      if (currentStatus === 'executed') {
        if (targetAppliance?.id && targetAppliance?.esp32Id) {
          await upsertApplianceInSupabase({
            ...targetAppliance,
            lastUpdated: new Date().toISOString(),
          });
        }
        return NextResponse.json({
          ok: true,
          commandId,
          status: 'executed',
          executedAt: row?.executed_at || new Date().toISOString(),
        });
      }

      if (markTimeout && currentStatus === 'pending') {
        await supabase
          .from('device_commands')
          .update({ status: 'timeout' })
          .eq('id', commandId);
        return NextResponse.json({
          ok: true,
          commandId,
          status: 'timeout',
        });
      }

      return NextResponse.json({
        ok: true,
        commandId,
        status: currentStatus,
      });
    }

    // 1B. Hardware Node Command (reset_energy / learn_ir / stop_learn_ir / replay_ir / test_ir) for ESP8266
    if (action === 'hardware_command') {
      const { esp32Id, esp32Name, firmwareCommand, rawData } = body as {
        esp32Id: string;
        esp32Name?: string;
        firmwareCommand:
          | 'reset_energy'
          | 'learn_ir'
          | 'stop_learn_ir'
          | 'replay_ir'
          | 'test_ir';
        rawData?: string;
      };

      if (
        !esp32Id ||
        (firmwareCommand !== 'reset_energy' &&
          firmwareCommand !== 'learn_ir' &&
          firmwareCommand !== 'stop_learn_ir' &&
          firmwareCommand !== 'replay_ir' &&
          firmwareCommand !== 'test_ir')
      ) {
        return NextResponse.json(
          { error: 'Perintah perangkat tidak valid' },
          { status: 400 }
        );
      }

      const nowIso = new Date().toISOString();
      const command: DeviceCommand = {
        id: `cmd-hw-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        esp32Id,
        esp32Name: esp32Name || esp32Id,
        applianceId: '',
        applianceName:
          firmwareCommand === 'reset_energy'
            ? 'Monitoring Listrik AC'
            : firmwareCommand === 'test_ir' || firmwareCommand === 'replay_ir'
            ? 'Pemancar Sinyal AC'
            : 'Sensor Remote AC',
        source: firmwareCommand === 'reset_energy' ? 'Web' : 'Scanner',
        actionSummary:
          firmwareCommand === 'reset_energy'
            ? 'Reset Pemakaian Listrik (kWh)'
            : firmwareCommand === 'test_ir'
            ? 'Tes Sinyal ke AC'
            : firmwareCommand === 'replay_ir'
            ? 'Pancar Ulang Sinyal Remote'
            : firmwareCommand === 'stop_learn_ir'
            ? 'Hentikan Scan Remote'
            : 'Scan Sinyal Remote',
        payload: {
          power: true,
          temp: 24,
          mode: 'cool',
          fan: 'auto',
          swing: false,
          protocol: 'COOLIX',
          protocolBits: 24,
          freqKhz: 38,
          gpioTx: 23,
          iracClass: 'IRac',
          ...(rawData ? { raw_data: rawData } : {}),
        },
        status: 'pending',
        createdAt: nowIso,
      };

      // Enqueue directly into Next.js API memory queue for immediate ESP8266 execution via /api/esp
      enqueueDirectEspCommand({
        id: command.id,
        nodeId: esp32Id,
        command: firmwareCommand,
        payload: command.payload,
        createdAt: nowIso,
      });

      // Mark older unexecuted hardware pending commands on this ESP node as timeout
      try {
        const supabase = getSupabaseServerClient();
        await supabase
          .from('device_commands')
          .update({ status: 'timeout' })
          .eq('esp32_id', esp32Id)
          .eq('status', 'pending');
      } catch {
        // Ignore cleanup error
      }

      const cmdRes = await insertCommandInSupabase(command, firmwareCommand);
      return NextResponse.json({
        ok: cmdRes.ok,
        persisted: cmdRes.ok,
        error: cmdRes.error,
        command,
      });
    }

    // 1C. Real IR Scanner Test Signal -> inserts real pending set_ac command to Supabase for ESP8266 execution
    if (action === 'test_ir_signal') {
      const {
        esp32Id,
        esp32Name,
        brand,
        protocol,
        bits = 24,
        power = true,
        temp = 24,
        mode = 'cool',
        fan = 'auto',
        swing = false,
        label,
      } = body as {
        esp32Id: string;
        esp32Name?: string;
        brand: string;
        protocol: string;
        bits?: number;
        power?: boolean;
        temp?: number;
        mode?: 'cool' | 'dry' | 'fan' | 'auto';
        fan?: 'auto' | 'low' | 'med' | 'high';
        swing?: boolean;
        label?: string;
      };

      if (!esp32Id || !protocol) {
        return NextResponse.json(
          { error: 'esp32Id dan protocol wajib diisi untuk uji IR.' },
          { status: 400 }
        );
      }

      const safeTemp = Math.min(30, Math.max(16, Math.round(temp)));
      const nowIso = new Date().toISOString();
      const command: DeviceCommand = {
        id: `cmd-test-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        esp32Id,
        esp32Name: esp32Name || esp32Id,
        applianceId: '',
        applianceName: `Tes Scanner (${brand || protocol})`,
        source: 'Scanner',
        actionSummary:
          label ||
          `Tes IR ${protocol} · ${power ? 'ON' : 'OFF'} · ${safeTemp}°C`,
        payload: {
          power,
          temp: safeTemp,
          mode,
          fan,
          swing,
          protocol: protocol.toUpperCase(),
          protocolBits: bits,
          freqKhz: 38,
          gpioTx: 23,
          iracClass: 'IRac',
        },
        status: 'pending',
        createdAt: nowIso,
      };

      // Enqueue directly into Next.js API memory queue for immediate ESP8266 execution via /api/esp
      enqueueDirectEspCommand({
        id: command.id,
        nodeId: esp32Id,
        command: 'set_ac',
        payload: command.payload,
        createdAt: nowIso,
      });

      // Mark older unexecuted pending commands on this ESP node as timeout
      try {
        const supabase = getSupabaseServerClient();
        await supabase
          .from('device_commands')
          .update({ status: 'timeout' })
          .eq('esp32_id', esp32Id)
          .eq('status', 'pending');
      } catch {
        // Ignore cleanup error
      }

      const cmdRes = await insertCommandInSupabase(command, 'set_ac');
      return NextResponse.json({
        ok: cmdRes.ok,
        persisted: cmdRes.ok,
        error: cmdRes.error,
        command,
      });
    }

    // 2. Upsert ESP8266 Node
    if (action === 'upsert_node') {
      const { node } = body as { node: ESP32Node };
      if (!node?.id || !node?.name) {
        return NextResponse.json(
          { error: 'Data perangkat ESP8266 tidak lengkap' },
          { status: 400 }
        );
      }
      const dbRes = await upsertNodeInSupabase(node);
      return NextResponse.json({
        ok: dbRes.ok,
        persisted: dbRes.ok,
        error: dbRes.error,
        node,
      });
    }

    // 3. Delete ESP8266 Node
    if (action === 'delete_node') {
      const { esp32Id } = body as { esp32Id: string };
      const dbRes = await deleteNodeInSupabase(esp32Id);
      return NextResponse.json({
        ok: dbRes.ok,
        persisted: dbRes.ok,
        error: dbRes.error,
      });
    }

    // 4. Upsert AC Appliance (Add, Edit, or Scanner Save)
    if (action === 'upsert_appliance') {
      const { appliance, command } = body as {
        appliance: ACAppliance;
        command?: DeviceCommand;
      };
      if (!appliance?.id || !appliance?.esp32Id) {
        return NextResponse.json(
          { error: 'Data unit AC tidak lengkap' },
          { status: 400 }
        );
      }
      const appRes = await upsertApplianceInSupabase(appliance);
      if (command) {
        enqueueDirectEspCommand({
          id: command.id,
          nodeId: appliance.esp32Id,
          command: 'set_ac',
          payload: command.payload,
          createdAt: command.createdAt,
        });
        await insertCommandInSupabase(command);
      }
      return NextResponse.json({
        ok: appRes.ok,
        persisted: appRes.ok,
        error: appRes.error,
        appliance,
      });
    }

    // 5. Delete AC Appliance
    if (action === 'delete_appliance') {
      const { applianceId } = body as { applianceId: string };
      const dbRes = await deleteApplianceInSupabase(applianceId);
      return NextResponse.json({
        ok: dbRes.ok,
        persisted: dbRes.ok,
        error: dbRes.error,
      });
    }

    // 6. Clear command history for a user's nodes
    if (action === 'clear_history') {
      const { esp32Ids } = body as { esp32Ids?: string[] };
      const supabase = getSupabaseServerClient();
      if (Array.isArray(esp32Ids) && esp32Ids.length > 0) {
        const { error } = await supabase
          .from('device_commands')
          .delete()
          .in('esp32_id', esp32Ids);
        return NextResponse.json({ ok: !error, error: error?.message });
      }
      return NextResponse.json({ ok: true });
    }

    // 6B. Delete a detected IR learned code (and any identical duplicate rows) from ir_learned_codes
    if (action === 'delete_learned_ir') {
      const { codeId, nodeId, protocol, rawHex } = body as {
        codeId?: string;
        nodeId?: string;
        protocol?: string;
        rawHex?: string;
      };
      if (!codeId) {
        return NextResponse.json(
          { error: 'codeId wajib diisi' },
          { status: 400 }
        );
      }
      const supabase = getSupabaseServerClient();
      const { error } = await supabase
        .from('ir_learned_codes')
        .delete()
        .eq('id', codeId);

      if (nodeId && protocol && rawHex) {
        await supabase
          .from('ir_learned_codes')
          .delete()
          .eq('node_id', nodeId)
          .eq('protocol', protocol)
          .eq('raw_hex', rawHex);
      }
      return NextResponse.json({ ok: !error, error: error?.message });
    }

    // 7. ESP8266 Heartbeat, DHT22 + PZEM-004T Telemetry, and Command Polling
    if (
      action === 'heartbeat' ||
      action === 'esp32_heartbeat' ||
      action === 'poll_commands'
    ) {
      const {
        esp32Id,
        deviceToken,
        temperature,
        humidity,
        voltage,
        current,
        power,
        energy,
        frequency,
        pf,
        ipAddress,
        macAddress,
      } = body;
      const bearerToken = extractBearerToken(req, deviceToken);

      const dbSnapshot = await fetchAllFromSupabase();
      const allNodes = dbSnapshot.esp32Nodes || [];

      const node = allNodes.find(
        (n) =>
          (esp32Id && n.id === esp32Id) ||
          (bearerToken &&
            (n.deviceToken === bearerToken ||
              n.tokenHash === hashDeviceToken(bearerToken)))
      );

      if (!node) {
        return NextResponse.json(
          { error: 'Device token atau ID perangkat tidak terdaftar di Supabase' },
          { status: 401 }
        );
      }

      const nowIso = new Date().toISOString();
      const nextNode: ESP32Node = {
        ...node,
        lastSeen: nowIso,
        ipAddress: ipAddress || node.ipAddress,
        macAddress: macAddress || node.macAddress,
      };

      if (typeof temperature === 'number' && !Number.isNaN(temperature) && temperature > 0) {
        nextNode.temperature = Number(temperature.toFixed(1));
      }
      if (typeof humidity === 'number' && !Number.isNaN(humidity) && humidity > 0) {
        nextNode.humidity = Math.round(humidity);
      }
      if (typeof voltage === 'number' && Number.isFinite(voltage) && voltage > 0) {
        nextNode.pzem = {
          voltage: Number(voltage.toFixed(1)),
          current: typeof current === 'number' && Number.isFinite(current) ? Number(current.toFixed(2)) : 0,
          power: typeof power === 'number' && Number.isFinite(power) ? Number(power.toFixed(1)) : 0,
          energy: typeof energy === 'number' && Number.isFinite(energy) ? Number(energy.toFixed(3)) : 0,
          frequency: typeof frequency === 'number' && Number.isFinite(frequency) ? Number(frequency.toFixed(1)) : 50.0,
          pf: typeof pf === 'number' && Number.isFinite(pf) ? Number(pf.toFixed(2)) : 0,
        };
      }
      if (
        action !== 'poll_commands' &&
        typeof temperature === 'number' &&
        temperature > 0 &&
        typeof humidity === 'number' &&
        humidity > 0
      ) {
        const d = new Date(Date.now() + 7 * 3600 * 1000);
        const timeLabel = `${String(d.getUTCHours()).padStart(2, '0')}:${String(
          d.getUTCMinutes()
        ).padStart(2, '0')}`;
        nextNode.telemetryHistory = [
          ...nextNode.telemetryHistory.slice(-11),
          {
            time: timeLabel,
            temp: nextNode.temperature,
            humidity: nextNode.humidity,
          },
        ];
      }

      await upsertNodeInSupabase(nextNode);
      const pendingRes = await fetchPendingCommandsForNode(nextNode.id);

      return NextResponse.json({
        ok: true,
        node: nextNode,
        pendingCommands: pendingRes.ok ? pendingRes.commands : [],
      });
    }

    // 8. ESP8266 IR Scanner Capture (VS1838B on D6 / GPIO 12)
    if (action === 'scanner_capture') {
      const { esp32Id, deviceToken, protocol, bits, sampleHex } = body;
      const bearerToken = extractBearerToken(req, deviceToken);
      const dbSnapshot = await fetchAllFromSupabase();
      const allNodes = dbSnapshot.esp32Nodes || [];

      const node = allNodes.find(
        (n) =>
          (esp32Id && n.id === esp32Id) ||
          (bearerToken &&
            (n.deviceToken === bearerToken ||
              n.tokenHash === hashDeviceToken(bearerToken)))
      );

      if (!node) {
        return NextResponse.json(
          { error: 'Device token tidak valid' },
          { status: 401 }
        );
      }

      const dbRes = await insertScannerEventInSupabase({
        esp32Id: node.id,
        protocol: String(protocol || 'UNKNOWN'),
        bits: Number(bits || 0),
        sampleHex: String(sampleHex || ''),
      });

      return NextResponse.json({
        ok: dbRes.ok,
        persisted: dbRes.ok,
        esp32Id: node.id,
        protocol,
        bits,
      });
    }

    return NextResponse.json({ error: 'Action tidak dikenali' }, { status: 400 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
