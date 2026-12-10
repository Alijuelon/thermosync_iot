import { NextRequest, NextResponse } from 'next/server';
import {
  acknowledgeDirectEspCommand,
  enqueueDirectEspCommand,
  markSupabaseNodeSynced,
  recordLiveEspTelemetry,
  recordLiveLearnedIr,
  shouldThrottleSupabaseNodeSync,
  takePendingDirectEspCommands,
  touchLiveEspPresence,
  type DirectEspCommandItem,
} from '@/lib/esp-command-queue';
import { getSupabaseServerClient } from '@/lib/supabase';
import type { FirmwareCommandAction } from '@/lib/supabase-iot-repo';

export const dynamic = 'force-dynamic';

function parseOptionalNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

/**
 * Direct Next.js API endpoint for ESP8266 (/api/esp)
 * ESP8266 NEVER talks to Supabase directly; Next.js receives all sensor telemetry,
 * heartbeats, scanned IR codes, and command ACKs from ESP8266, updates the
 * real-time in-memory store immediately, and persists to Supabase server-side.
 *
 * - GET  /api/esp?node_id=esp8266-utama :
 *     Touches node online presence & returns compact JSON array of pending commands.
 * - POST /api/esp :
 *     Handles `action`: 'heartbeat' | 'telemetry' | 'ack_command' | 'learned_ir'
 *     (plus backward-compatible command enqueueing).
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const nodeId = (
    searchParams.get('node_id') ||
    searchParams.get('esp32_id') ||
    'esp8266-utama'
  ).trim();

  // Immediately mark node online in real-time memory store whenever ESP8266 polls
  touchLiveEspPresence({ nodeId });

  // 1. Check in-memory Next.js queue first
  const memoryCommands = takePendingDirectEspCommands(nodeId);
  const seenIds = new Set(memoryCommands.map((c) => c.id));
  const combined: DirectEspCommandItem[] = [...memoryCommands];

  // 2. Also check Supabase pending commands & refresh device_nodes.last_seen (throttled)
  try {
    const supabase = getSupabaseServerClient();

    if (!shouldThrottleSupabaseNodeSync(nodeId, 20000)) {
      markSupabaseNodeSynced(nodeId);
      await supabase
        .from('device_nodes')
        .update({
          status: 'online',
          last_seen: new Date().toISOString(),
        })
        .eq('node_id', nodeId);
    }

    const { data: pendingRows } = await supabase
      .from('device_commands')
      .select('id, node_id, esp32_id, command, payload, created_at')
      .or(`node_id.eq.${nodeId},esp32_id.eq.${nodeId}`)
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(3);

    if (Array.isArray(pendingRows) && pendingRows.length > 0) {
      for (const row of pendingRows) {
        const cmdId = String(row.id);
        if (!seenIds.has(cmdId)) {
          seenIds.add(cmdId);
          const item: DirectEspCommandItem = {
            id: cmdId,
            nodeId,
            command: (row.command as FirmwareCommandAction) || 'set_ac',
            payload:
              row.payload && typeof row.payload === 'object'
                ? (row.payload as DirectEspCommandItem['payload'])
                : {},
            createdAt: String(row.created_at || new Date().toISOString()),
            dispatchedAt: Date.now(),
          };
          enqueueDirectEspCommand(item);
          combined.push(item);
        }
      }
    }
  } catch {
    // Keep serving in-memory queue even if storage lookup fails
  }

  // Return compact JSON array directly compatible with ESP8266 ArduinoJson parser
  const compactList = combined.map((item) => ({
    id: item.id,
    command: item.command,
    payload: {
      ...(item.payload.protocol ? { protocol: item.payload.protocol } : {}),
      ...(typeof item.payload.power === 'boolean'
        ? { power: item.payload.power }
        : {}),
      ...(typeof item.payload.temp === 'number'
        ? { temp: item.payload.temp }
        : {}),
      ...(item.payload.mode ? { mode: item.payload.mode } : {}),
      ...(item.payload.fan ? { fan: item.payload.fan } : {}),
      ...(typeof item.payload.swing === 'boolean'
        ? { swing: item.payload.swing }
        : {}),
      ...(item.payload.raw_data ? { raw_data: item.payload.raw_data } : {}),
    },
  }));

  return NextResponse.json(compactList, {
    status: 200,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const action = typeof body.action === 'string' ? body.action.trim() : '';
    const nodeId = String(
      body.node_id || body.esp32Id || 'esp8266-utama'
    ).trim();

    // 1. ESP8266 Heartbeat / Registration
    if (action === 'heartbeat') {
      const name =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim()
          : 'ESP8266 Utama (Smart AC Controller)';
      const deviceToken =
        typeof body.device_token === 'string' && body.device_token.trim()
          ? body.device_token.trim()
          : 'ts_live_esp8266_utama';
      const firmwareVersion =
        typeof body.firmware_version === 'string' && body.firmware_version.trim()
          ? body.firmware_version.trim()
          : 'v4.0.0-esp8266-nextjs-direct';
      const ipAddress =
        typeof body.ip_address === 'string' ? body.ip_address.trim() : '';
      const wifiSsid =
        typeof body.wifi_ssid === 'string' ? body.wifi_ssid.trim() : '';
      const rssi = parseOptionalNum(body.rssi);

      touchLiveEspPresence({
        nodeId,
        name,
        deviceToken,
        firmwareVersion,
        ipAddress,
        wifiSsid,
        rssi,
      });

      let persisted = false;
      let dbError: string | undefined;
      try {
        const supabase = getSupabaseServerClient();
        const nowIso = new Date().toISOString();
        const { error } = await supabase.from('device_nodes').upsert(
          {
            node_id: nodeId,
            name,
            device_token: deviceToken,
            firmware_version: firmwareVersion,
            ip_address: ipAddress,
            wifi_ssid: wifiSsid,
            status: 'online',
            last_seen: nowIso,
          },
          { onConflict: 'node_id' }
        );
        if (error) {
          dbError = error.message;
        } else {
          persisted = true;
          markSupabaseNodeSynced(nodeId);
        }
      } catch (err: unknown) {
        dbError = err instanceof Error ? err.message : 'Supabase upsert error';
      }

      return NextResponse.json({
        ok: true,
        action: 'heartbeat',
        node_id: nodeId,
        persisted,
        ...(dbError ? { error: dbError } : {}),
      });
    }

    // 2. ESP8266 Real-Time Sensor Telemetry (DHT22 + PZEM-004T + Wi-Fi + AC State)
    if (action === 'telemetry') {
      const temperature = parseOptionalNum(body.temperature);
      const humidity = parseOptionalNum(body.humidity);
      const voltage = parseOptionalNum(body.voltage);
      const current = parseOptionalNum(body.current);
      const power = parseOptionalNum(body.power);
      const energy = parseOptionalNum(body.energy);
      const frequency = parseOptionalNum(body.frequency);
      const powerFactor = parseOptionalNum(body.power_factor ?? body.pf);
      const rssi = parseOptionalNum(body.rssi);
      const ipAddress =
        typeof body.ip_address === 'string' ? body.ip_address.trim() : undefined;
      const wifiSsid =
        typeof body.wifi_ssid === 'string' ? body.wifi_ssid.trim() : undefined;
      const firmwareVersion =
        typeof body.firmware_version === 'string'
          ? body.firmware_version.trim()
          : undefined;
      const acPower =
        typeof body.ac_power === 'boolean' ? body.ac_power : null;
      const acTemp = parseOptionalNum(body.ac_temp);
      const acMode =
        typeof body.ac_mode === 'string' ? body.ac_mode.trim() : null;
      const acFan =
        typeof body.ac_fan === 'string' ? body.ac_fan.trim() : null;
      const acProtocol =
        typeof body.ac_protocol === 'string'
          ? body.ac_protocol.trim().toUpperCase()
          : null;

      recordLiveEspTelemetry({
        nodeId,
        firmwareVersion,
        ipAddress,
        wifiSsid,
        rssi,
        temperature,
        humidity,
        voltage,
        current,
        power,
        energy,
        frequency,
        powerFactor,
        acPower,
        acTemp,
        acMode,
        acFan,
        acProtocol,
      });

      let persisted = false;
      let dbError: string | undefined;
      try {
        const supabase = getSupabaseServerClient();
        const nowIso = new Date().toISOString();

        const { error: logErr } = await supabase.from('telemetry_logs').insert({
          node_id: nodeId,
          temperature,
          humidity,
          voltage,
          current,
          power,
          energy,
          frequency,
          power_factor: powerFactor,
          rssi,
          ac_power: acPower,
          ac_temp: acTemp,
          ac_mode: acMode,
          ac_fan: acFan,
          ac_protocol: acProtocol,
        });

        if (logErr) {
          dbError = logErr.message;
        } else {
          persisted = true;
        }

        await supabase.from('device_nodes').upsert(
          {
            node_id: nodeId,
            ...(ipAddress ? { ip_address: ipAddress } : {}),
            ...(wifiSsid ? { wifi_ssid: wifiSsid } : {}),
            ...(firmwareVersion ? { firmware_version: firmwareVersion } : {}),
            status: 'online',
            last_seen: nowIso,
          },
          { onConflict: 'node_id' }
        );
        markSupabaseNodeSynced(nodeId);
      } catch (err: unknown) {
        dbError = err instanceof Error ? err.message : 'Telemetry persist error';
      }

      return NextResponse.json({
        ok: true,
        action: 'telemetry',
        node_id: nodeId,
        persisted,
        ...(dbError ? { error: dbError } : {}),
      });
    }

    // 3. ESP8266 Command Execution Confirmation (ACK after ESP executes hardware action)
    if (action === 'ack_command') {
      const commandId = String(body.command_id || body.id || '').trim();
      if (!commandId) {
        return NextResponse.json(
          { ok: false, error: 'command_id wajib diisi' },
          { status: 400 }
        );
      }

      acknowledgeDirectEspCommand(commandId, nodeId);
      touchLiveEspPresence({ nodeId });

      let persisted = false;
      let dbError: string | undefined;
      try {
        const supabase = getSupabaseServerClient();
        const { error } = await supabase
          .from('device_commands')
          .update({
            status: 'executed',
            executed_at: new Date().toISOString(),
          })
          .eq('id', commandId);
        if (error) {
          dbError = error.message;
        } else {
          persisted = true;
        }
      } catch (err: unknown) {
        dbError = err instanceof Error ? err.message : 'Command ACK persist error';
      }

      return NextResponse.json({
        ok: true,
        action: 'ack_command',
        command_id: commandId,
        status: 'executed',
        persisted,
        ...(dbError ? { error: dbError } : {}),
      });
    }

    // 4. ESP8266 Scanned IR Remote Signal (with anti-duplication handled by Next.js)
    if (action === 'learned_ir') {
      const protocol = String(body.protocol || 'UNKNOWN')
        .trim()
        .toUpperCase();
      const rawHex = String(body.raw_hex || '').trim();
      const bits = Number(body.bits ?? 0) || 0;
      const rawData =
        typeof body.raw_data === 'string' ? body.raw_data.trim() : undefined;

      touchLiveEspPresence({ nodeId });
      const liveResult = recordLiveLearnedIr({
        nodeId,
        protocol,
        rawHex,
        bits,
        rawData,
      });

      let duplicate = liveResult.duplicate;
      let persisted = false;
      let dbError: string | undefined;

      try {
        const supabase = getSupabaseServerClient();
        const { data: existingRows } = await supabase
          .from('ir_learned_codes')
          .select('id')
          .eq('node_id', nodeId)
          .eq('protocol', protocol)
          .eq('raw_hex', rawHex)
          .limit(1);

        if (Array.isArray(existingRows) && existingRows.length > 0) {
          duplicate = true;
          persisted = true;
        } else {
          const { error } = await supabase.from('ir_learned_codes').insert({
            node_id: nodeId,
            protocol,
            raw_hex: rawHex,
            bits,
            ...(rawData ? { raw_data: rawData } : {}),
          });
          if (error) {
            dbError = error.message;
          } else {
            persisted = true;
          }
        }
      } catch (err: unknown) {
        dbError = err instanceof Error ? err.message : 'IR save error';
      }

      return NextResponse.json({
        ok: true,
        action: 'learned_ir',
        node_id: nodeId,
        protocol,
        raw_hex: rawHex,
        bits,
        duplicate,
        persisted,
        ...(dbError ? { error: dbError } : {}),
      });
    }

    // 5. Fallback: Enqueue direct command
    const command = (body.command || 'set_ac') as FirmwareCommandAction;
    const payload =
      body.payload && typeof body.payload === 'object' ? body.payload : {};

    const item: DirectEspCommandItem = {
      id: String(
        body.id || `cmd-direct-${Date.now()}-${Math.floor(Math.random() * 1000)}`
      ),
      nodeId,
      command,
      payload,
      createdAt: new Date().toISOString(),
    };

    enqueueDirectEspCommand(item);

    return NextResponse.json({
      ok: true,
      queued: item,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Invalid JSON payload';
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
