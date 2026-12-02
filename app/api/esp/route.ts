import { NextRequest, NextResponse } from 'next/server';
import {
  drainDirectEspCommands,
  enqueueDirectEspCommand,
  type DirectEspCommandItem,
} from '@/lib/esp-command-queue';
import { getSupabaseServerClient } from '@/lib/supabase';
import type { FirmwareCommandAction } from '@/lib/supabase-iot-repo';

export const dynamic = 'force-dynamic';

/**
 * Direct Next.js API endpoint for ESP8266 Command Execution (/api/esp)
 * - ESP8266 polls: GET /api/esp?node_id=esp8266-utama
 * - Returns compact JSON array of pending commands and automatically marks them
 *   as 'executed' in Supabase storage on the server side (ESP8266 does NOT need
 *   to query or PATCH Supabase for commands).
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const nodeId = (
    searchParams.get('node_id') ||
    searchParams.get('esp32_id') ||
    'esp8266-utama'
  ).trim();

  // 1. Drain fast in-memory Next.js command queue first
  const memoryCommands = drainDirectEspCommands(nodeId);
  const seenIds = new Set(memoryCommands.map((c) => c.id));
  const combined: DirectEspCommandItem[] = [...memoryCommands];

  // 2. Also check Supabase storage in case a command was enqueued on another worker/URL
  try {
    const supabase = getSupabaseServerClient();
    const { data: pendingRows } = await supabase
      .from('device_commands')
      .select('id, node_id, esp32_id, command, payload, created_at')
      .or(`node_id.eq.${nodeId},esp32_id.eq.${nodeId}`)
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(5);

    if (Array.isArray(pendingRows) && pendingRows.length > 0) {
      for (const row of pendingRows) {
        const cmdId = String(row.id);
        if (!seenIds.has(cmdId)) {
          seenIds.add(cmdId);
          combined.push({
            id: cmdId,
            nodeId,
            command: (row.command as FirmwareCommandAction) || 'set_ac',
            payload:
              row.payload && typeof row.payload === 'object'
                ? (row.payload as DirectEspCommandItem['payload'])
                : {},
            createdAt: String(row.created_at || new Date().toISOString()),
          });
        }
      }
    }

    // 3. Server-side auto-acknowledge in Supabase storage so ESP8266 never needs to PATCH
    if (combined.length > 0) {
      const idsToAck = combined.map((c) => c.id);
      await supabase
        .from('device_commands')
        .update({
          status: 'executed',
          executed_at: new Date().toISOString(),
        })
        .in('id', idsToAck);
    }
  } catch {
    // Ignore storage sync error; still deliver in-memory commands to ESP8266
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
    const nodeId = String(body.node_id || body.esp32Id || 'esp8266-utama').trim();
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
