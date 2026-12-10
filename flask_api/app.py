import os
import time
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from typing import Any, Dict, List, Optional, Tuple

import requests
from dotenv import load_dotenv
from flask import Flask, jsonify, make_response, request
from flask_cors import CORS

load_dotenv()

SUPABASE_URL = (
    os.getenv("SUPABASE_URL")
    or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
    or "https://yxjouwqlhxyavkvacffm.supabase.co"
).strip().rstrip("/")

SUPABASE_KEY = (
    os.getenv("SUPABASE_KEY")
    or os.getenv("SUPABASE_SECRET_KEY")
    or os.getenv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")
    or "sb_publishable_5Seo0EalLnpxVHfGbpS_pQ_w5bS7AJj"
).strip()

app = Flask(__name__)
CORS(app, resources={r"/api/*": {"origins": "*"}})

# ============================================================================
# In-memory real-time store (instant sync + backed by Supabase PostgREST)
# ============================================================================
_store_lock = threading.Lock()
_pending_queue: Dict[str, List[Dict[str, Any]]] = {}
_executed_ids: Dict[str, float] = {}
_live_nodes: Dict[str, Dict[str, Any]] = {}
_live_learned_ir: Dict[str, List[Dict[str, Any]]] = {}
_last_supabase_node_sync: Dict[str, float] = {}


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def parse_iso_ms(value: Optional[str]) -> float:
    if not value or not isinstance(value, str):
        return 0.0
    try:
        clean = value.strip()
        if clean.endswith("Z"):
            clean = clean[:-1] + "+00:00"
        return datetime.fromisoformat(clean).timestamp() * 1000.0
    except Exception:
        return 0.0


def format_wib_hhmm(iso_str: str) -> str:
    ms = parse_iso_ms(iso_str)
    if ms <= 0:
        return "--:--"
    dt = datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc) + timedelta(hours=7)
    return dt.strftime("%H:%M")


def parse_optional_float(val: Any) -> Optional[float]:
    if val is None or val == "" or isinstance(val, bool):
        return None
    try:
        num = float(val)
        return num if num == num else None
    except Exception:
        return None


def normalize_ir_tx_pin(pin: Any) -> int:
    try:
        p = int(pin)
        if p in (23, 25, 26, 27):
            return p
    except Exception:
        pass
    return 23


def normalize_ac_mode(raw: Optional[str]) -> str:
    if raw in ("cool", "dry", "fan", "auto"):
        return raw
    return "cool"


def normalize_fan_speed(raw: Optional[str]) -> str:
    if raw in ("low", "med", "high", "auto"):
        return raw
    if raw == "medium":
        return "med"
    return "auto"


def format_command_summary(payload: Dict[str, Any]) -> str:
    if not payload.get("power"):
        return "OFF"
    mode = str(payload.get("mode") or "cool").upper()
    temp = payload.get("temp", 24)
    fan = str(payload.get("fan") or "auto").upper()
    swing = " · Swing" if payload.get("swing") else ""
    return f"ON · {temp}°C · {mode} · Fan {fan}{swing}"


# ============================================================================
# Supabase PostgREST HTTP Helper (zero heavy SDK dependencies)
# ============================================================================
def sb_headers(extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    headers = {
        "apikey": SUPABASE_KEY,
        "Content-Type": "application/json",
    }
    # Legacy JWT keys (eyJ...) require Authorization Bearer header as well
    if SUPABASE_KEY.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {SUPABASE_KEY}"
    if extra:
        headers.update(extra)
    return headers


def sb_request(
    method: str,
    table: str,
    params: Optional[Dict[str, str]] = None,
    json_data: Any = None,
    prefer: Optional[str] = None,
    timeout: float = 8.0,
) -> Tuple[bool, Any, Optional[str]]:
    url = f"{SUPABASE_URL}/rest/v1/{table}"
    extra = {"Prefer": prefer} if prefer else None
    try:
        resp = requests.request(
            method=method.upper(),
            url=url,
            headers=sb_headers(extra),
            params=params,
            json=json_data,
            timeout=timeout,
        )
        if resp.status_code >= 400:
            err_msg = resp.text
            try:
                err_json = resp.json()
                if isinstance(err_json, dict) and err_json.get("message"):
                    err_msg = str(err_json.get("message"))
            except Exception:
                pass
            return False, None, err_msg

        if not resp.text.strip():
            return True, None, None
        return True, resp.json(), None
    except Exception as exc:
        return False, None, str(exc)


def sb_select(
    table: str,
    select: str = "*",
    filters: Optional[Dict[str, str]] = None,
    order: Optional[str] = None,
    limit: Optional[int] = None,
) -> Tuple[bool, List[Dict[str, Any]], Optional[str]]:
    params: Dict[str, str] = {"select": select}
    if filters:
        params.update(filters)
    if order:
        params["order"] = order
    if limit is not None:
        params["limit"] = str(limit)
    ok, data, err = sb_request("GET", table, params=params)
    if not ok:
        return False, [], err
    return True, data if isinstance(data, list) else [], None


def sb_upsert(
    table: str, payload: Dict[str, Any], on_conflict: str
) -> Tuple[bool, Optional[str]]:
    ok, _, err = sb_request(
        "POST",
        table,
        params={"on_conflict": on_conflict},
        json_data=payload,
        prefer="resolution=merge-duplicates,return=minimal",
    )
    return ok, err


def sb_insert(table: str, payload: Dict[str, Any]) -> Tuple[bool, Optional[str]]:
    ok, _, err = sb_request(
        "POST", table, json_data=payload, prefer="return=minimal"
    )
    return ok, err


def sb_update(
    table: str, filters: Dict[str, str], payload: Dict[str, Any]
) -> Tuple[bool, Optional[str]]:
    ok, _, err = sb_request(
        "PATCH", table, params=filters, json_data=payload, prefer="return=minimal"
    )
    return ok, err


def sb_delete(table: str, filters: Dict[str, str]) -> Tuple[bool, Optional[str]]:
    ok, _, err = sb_request("DELETE", table, params=filters)
    return ok, err


# ============================================================================
# Live Memory Helpers
# ============================================================================
def touch_live_presence(
    node_id: str,
    name: Optional[str] = None,
    device_token: Optional[str] = None,
    firmware_version: Optional[str] = None,
    ip_address: Optional[str] = None,
    wifi_ssid: Optional[str] = None,
    rssi: Optional[float] = None,
) -> None:
    key = node_id.strip()
    ts = now_iso()
    with _store_lock:
        prev = _live_nodes.get(key, {})
        _live_nodes[key] = {
            "nodeId": key,
            "name": name or prev.get("name"),
            "deviceToken": device_token or prev.get("deviceToken"),
            "firmwareVersion": firmware_version or prev.get("firmwareVersion"),
            "ipAddress": ip_address or prev.get("ipAddress"),
            "wifiSsid": wifi_ssid or prev.get("wifiSsid"),
            "rssi": rssi if rssi is not None else prev.get("rssi"),
            "lastSeen": ts,
            "temperature": prev.get("temperature"),
            "humidity": prev.get("humidity"),
            "pzem": prev.get("pzem"),
            "liveAcState": prev.get("liveAcState"),
            "telemetryHistory": prev.get("telemetryHistory", []),
            "recentLogs": prev.get("recentLogs", []),
        }


def record_live_telemetry(
    node_id: str,
    firmware_version: Optional[str],
    ip_address: Optional[str],
    wifi_ssid: Optional[str],
    rssi: Optional[float],
    temperature: Optional[float],
    humidity: Optional[float],
    voltage: Optional[float],
    current: Optional[float],
    power: Optional[float],
    energy: Optional[float],
    frequency: Optional[float],
    power_factor: Optional[float],
    ac_power: Optional[bool],
    ac_temp: Optional[float],
    ac_mode: Optional[str],
    ac_fan: Optional[str],
    ac_protocol: Optional[str],
) -> None:
    key = node_id.strip()
    ts = now_iso()
    valid_temp = round(temperature, 1) if temperature is not None and temperature > 0 else None
    valid_hum = round(humidity) if humidity is not None and humidity > 0 else None
    valid_voltage = round(voltage, 1) if voltage is not None and voltage > 0 else None

    pzem = None
    if valid_voltage is not None:
        pzem = {
            "voltage": valid_voltage,
            "current": round(current, 3) if current is not None else None,
            "power": round(power, 1) if power is not None else None,
            "energy": round(energy, 3) if energy is not None else None,
            "frequency": round(frequency, 1) if frequency is not None else None,
            "pf": round(power_factor, 2) if power_factor is not None else None,
        }

    with _store_lock:
        prev = _live_nodes.get(key, {})
        prev_hist = list(prev.get("telemetryHistory") or [])
        if valid_temp is not None:
            prev_hist.append(
                {
                    "time": format_wib_hhmm(ts),
                    "temp": valid_temp,
                    "humidity": valid_hum if valid_hum is not None else 0,
                }
            )
            prev_hist = prev_hist[-16:]

        live_ac_state = prev.get("liveAcState")
        if ac_power is not None or ac_protocol:
            live_ac_state = {
                "power": bool(ac_power) if ac_power is not None else False,
                "temp": int(ac_temp) if ac_temp is not None else 24,
                "mode": normalize_ac_mode(ac_mode),
                "fan": normalize_fan_speed(ac_fan),
                "protocol": ac_protocol or "COOLIX",
                "updatedAt": ts,
            }

        log_rec = {
            "id": f"live-{int(time.time() * 1000)}",
            "nodeId": key,
            "temperature": valid_temp,
            "humidity": valid_hum,
            "voltage": pzem["voltage"] if pzem else None,
            "current": pzem["current"] if pzem else None,
            "power": pzem["power"] if pzem else None,
            "energy": pzem["energy"] if pzem else None,
            "frequency": pzem["frequency"] if pzem else None,
            "pf": pzem["pf"] if pzem else None,
            "rssi": int(rssi) if rssi is not None else prev.get("rssi"),
            "acPower": ac_power,
            "acTemp": int(ac_temp) if ac_temp is not None else None,
            "acMode": ac_mode,
            "acProtocol": ac_protocol,
            "createdAt": ts,
        }

        recent_logs = [log_rec] + list(prev.get("recentLogs") or [])
        _live_nodes[key] = {
            "nodeId": key,
            "name": prev.get("name"),
            "deviceToken": prev.get("deviceToken"),
            "firmwareVersion": firmware_version or prev.get("firmwareVersion"),
            "ipAddress": ip_address or prev.get("ipAddress"),
            "wifiSsid": wifi_ssid or prev.get("wifiSsid"),
            "rssi": int(rssi) if rssi is not None else prev.get("rssi"),
            "lastSeen": ts,
            "temperature": valid_temp,
            "humidity": valid_hum,
            "pzem": pzem,
            "liveAcState": live_ac_state,
            "telemetryHistory": prev_hist,
            "recentLogs": recent_logs[:30],
        }


def enqueue_command_mem(
    cmd_id: str, node_id: str, command: str, payload: Dict[str, Any], created_at: str
) -> None:
    key = node_id.strip()
    with _store_lock:
        queue = _pending_queue.setdefault(key, [])
        if not any(c["id"] == cmd_id for c in queue):
            queue.append(
                {
                    "id": cmd_id,
                    "nodeId": key,
                    "command": command,
                    "payload": payload or {},
                    "createdAt": created_at,
                }
            )
        if len(queue) > 25:
            _pending_queue[key] = queue[-25:]


def take_pending_commands_mem(node_id: str) -> List[Dict[str, Any]]:
    key = node_id.strip()
    now_ms = time.time() * 1000.0
    with _store_lock:
        queue = _pending_queue.get(key, [])
        if not queue:
            return []
        active = [
            item
            for item in queue
            if item["id"] not in _executed_ids
            and (now_ms - parse_iso_ms(item.get("createdAt"))) < 120000.0
        ]
        _pending_queue[key] = active

        to_deliver = []
        for item in active:
            disp = item.get("dispatchedAt")
            if disp is None or (now_ms - disp) >= 6000.0:
                item["dispatchedAt"] = now_ms
                to_deliver.append(item)
        return to_deliver


def acknowledge_command_mem(cmd_id: str, node_id: Optional[str] = None) -> None:
    if not cmd_id:
        return
    with _store_lock:
        _executed_ids[cmd_id] = time.time() * 1000.0
        if len(_executed_ids) > 500:
            oldest = next(iter(_executed_ids))
            _executed_ids.pop(oldest, None)

        if node_id:
            key = node_id.strip()
            _pending_queue[key] = [
                c for c in _pending_queue.get(key, []) if c["id"] != cmd_id
            ]
        else:
            for k in list(_pending_queue.keys()):
                _pending_queue[k] = [
                    c for c in _pending_queue[k] if c["id"] != cmd_id
                ]


# ============================================================================
# Domain Mapping Helpers (Identical JSON Contract to Next.js /api/iot)
# ============================================================================
def map_db_node(row: Dict[str, Any]) -> Dict[str, Any]:
    raw_hist = row.get("telemetry_history")
    history = []
    if isinstance(raw_hist, list):
        for pt in raw_hist:
            if isinstance(pt, dict):
                history.append(
                    {
                        "time": str(pt.get("time") or ""),
                        "temp": float(pt.get("temp") or 0),
                        "humidity": float(pt.get("humidity") or pt.get("hum") or 0),
                    }
                )
    v = parse_optional_float(row.get("voltage"))
    c = parse_optional_float(row.get("current"))
    p = parse_optional_float(row.get("power"))
    e = parse_optional_float(row.get("energy"))
    f = parse_optional_float(row.get("frequency"))
    pf = parse_optional_float(row.get("pf"))
    pzem = (
        {"voltage": v, "current": c, "power": p, "energy": e, "frequency": f, "pf": pf}
        if any(x is not None for x in (v, c, p, e, f, pf))
        else None
    )
    node: Dict[str, Any] = {
        "id": row["id"],
        "userId": row.get("user_id") or "user-demo-1",
        "name": row.get("name") or row["id"],
        "roomLabel": row.get("room_label") or "",
        "macAddress": row.get("mac_address") or "",
        "ipAddress": row.get("ip_address") or "",
        "firmwareVersion": row.get("firmware_version") or "v4.0.0-esp8266-flask",
        "deviceToken": row.get("device_token") or "",
        "tokenHash": row.get("token_hash") or "",
        "lastSeen": row.get("last_seen") or "",
        "temperature": float(row.get("temperature") or 0),
        "humidity": int(float(row.get("humidity") or 0)),
        "telemetryHistory": history,
        "pinout": {
            "dht22": "GPIO 21",
            "irRx": "GPIO 18",
            "irTx": "Multi-Channel 1–4",
        },
    }
    if pzem is not None:
        node["pzem"] = pzem
    return node


def merge_live_device_data(
    legacy_nodes: List[Dict[str, Any]],
    device_nodes: List[Dict[str, Any]],
    telemetry_logs: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    by_id: Dict[str, Dict[str, Any]] = {}
    for row in legacy_nodes:
        by_id[row["id"]] = map_db_node(row)

    hardware_ids = set()
    for dn in device_nodes:
        nid = dn["node_id"]
        hardware_ids.add(nid)
        is_offline = str(dn.get("status") or "").strip().lower() == "offline"
        dn_last_seen = "" if is_offline else (dn.get("last_seen") or "")
        existing = by_id.get(nid)
        if existing:
            existing.update(
                {
                    "name": dn.get("name") or existing["name"],
                    "ipAddress": dn.get("ip_address") or existing["ipAddress"],
                    "wifiSsid": dn.get("wifi_ssid") or existing.get("wifiSsid"),
                    "firmwareVersion": dn.get("firmware_version")
                    or existing["firmwareVersion"],
                    "deviceToken": dn.get("device_token") or existing["deviceToken"],
                    "lastSeen": dn_last_seen,
                    "temperature": 0,
                    "humidity": 0,
                    "telemetryHistory": [],
                }
            )
            existing.pop("pzem", None)
        else:
            by_id[nid] = {
                "id": nid,
                "userId": "user-demo-1",
                "name": dn.get("name") or nid,
                "roomLabel": "Ruangan Utama",
                "macAddress": "",
                "ipAddress": dn.get("ip_address") or "",
                "wifiSsid": dn.get("wifi_ssid"),
                "firmwareVersion": dn.get("firmware_version") or "v4.0.0-esp8266-flask",
                "deviceToken": dn.get("device_token") or "",
                "tokenHash": dn.get("device_token") or "",
                "lastSeen": dn_last_seen,
                "temperature": 0,
                "humidity": 0,
                "telemetryHistory": [],
                "pinout": {
                    "dht22": "GPIO 21",
                    "irRx": "GPIO 18",
                    "irTx": "Multi-Channel 1–4",
                },
            }

    logs_by_node: Dict[str, List[Dict[str, Any]]] = {}
    for log in telemetry_logs:
        nid = log.get("node_id")
        if nid:
            logs_by_node.setdefault(nid, []).append(log)

    for nid, raw_logs in logs_by_node.items():
        sorted_desc = sorted(
            raw_logs, key=lambda r: parse_iso_ms(r.get("created_at")), reverse=True
        )
        latest = sorted_desc[0]
        existing = by_id.get(nid) or {
            "id": nid,
            "userId": "user-demo-1",
            "name": "ESP8266 Utama" if nid == "esp8266-utama" else nid,
            "roomLabel": "Ruangan Utama",
            "macAddress": "",
            "ipAddress": "",
            "firmwareVersion": "v4.0.0-esp8266-flask",
            "deviceToken": "",
            "tokenHash": "",
            "lastSeen": latest.get("created_at") or "",
            "temperature": 0,
            "humidity": 0,
            "telemetryHistory": [],
            "pinout": {
                "dht22": "GPIO 21",
                "irRx": "GPIO 18",
                "irTx": "Multi-Channel 1–4",
            },
        }

        latest_temp = parse_optional_float(latest.get("temperature"))
        latest_hum = parse_optional_float(latest.get("humidity"))
        has_live_dht = (latest_temp is not None and latest_temp > 0) or (
            latest_hum is not None and latest_hum > 0
        )

        v = parse_optional_float(latest.get("voltage"))
        c = parse_optional_float(latest.get("current"))
        p = parse_optional_float(latest.get("power"))
        e = parse_optional_float(latest.get("energy"))
        f = parse_optional_float(latest.get("frequency"))
        pf = parse_optional_float(latest.get("power_factor"))
        has_live_pzem = any(x is not None for x in (v, c, p, e, f, pf))

        log_history = []
        if has_live_dht:
            valid_logs = [
                l
                for l in sorted_desc
                if (parse_optional_float(l.get("temperature")) or 0) > 0
            ][:16]
            for l in reversed(valid_logs):
                log_history.append(
                    {
                        "time": format_wib_hhmm(l.get("created_at") or ""),
                        "temp": float(l.get("temperature") or 0),
                        "humidity": round(float(l.get("humidity") or 0)),
                    }
                )

        existing_ts = parse_iso_ms(existing.get("lastSeen")) if nid in hardware_ids else 0.0
        latest_ts = parse_iso_ms(latest.get("created_at"))
        existing["lastSeen"] = (
            latest.get("created_at") if latest_ts >= existing_ts else existing["lastSeen"]
        )
        existing["temperature"] = latest_temp if latest_temp and latest_temp > 0 else 0
        existing["humidity"] = round(latest_hum) if latest_hum and latest_hum > 0 else 0
        if isinstance(latest.get("rssi"), (int, float)):
            existing["rssi"] = int(latest["rssi"])
        if has_live_pzem:
            existing["pzem"] = {
                "voltage": v,
                "current": c,
                "power": p,
                "energy": e,
                "frequency": f,
                "pf": pf,
            }
        else:
            existing.pop("pzem", None)

        if isinstance(latest.get("ac_power"), bool) or latest.get("ac_protocol"):
            existing["liveAcState"] = {
                "power": bool(latest.get("ac_power")),
                "temp": int(latest.get("ac_temp") or 24),
                "mode": normalize_ac_mode(latest.get("ac_mode")),
                "fan": normalize_fan_speed(latest.get("ac_fan")),
                "protocol": latest.get("ac_protocol") or "COOLIX",
                "updatedAt": latest.get("created_at") or now_iso(),
            }
        existing["telemetryHistory"] = log_history
        by_id[nid] = existing

    # Overlay newer in-memory snapshots
    with _store_lock:
        snapshots = list(_live_nodes.values())
    for snap in snapshots:
        nid = snap["nodeId"]
        snap_ts = parse_iso_ms(snap.get("lastSeen"))
        existing = by_id.get(nid)
        if existing:
            if snap_ts >= parse_iso_ms(existing.get("lastSeen")):
                if snap.get("name"):
                    existing["name"] = snap["name"]
                if snap.get("firmwareVersion"):
                    existing["firmwareVersion"] = snap["firmwareVersion"]
                if snap.get("ipAddress"):
                    existing["ipAddress"] = snap["ipAddress"]
                if snap.get("wifiSsid"):
                    existing["wifiSsid"] = snap["wifiSsid"]
                if snap.get("rssi") is not None:
                    existing["rssi"] = snap["rssi"]
                existing["lastSeen"] = snap["lastSeen"]
                if snap.get("temperature") is not None:
                    existing["temperature"] = snap["temperature"]
                if snap.get("humidity") is not None:
                    existing["humidity"] = snap["humidity"]
                if snap.get("pzem") is not None:
                    existing["pzem"] = snap["pzem"]
                if snap.get("liveAcState") is not None:
                    existing["liveAcState"] = snap["liveAcState"]
                if snap.get("telemetryHistory"):
                    existing["telemetryHistory"] = snap["telemetryHistory"]
        else:
            by_id[nid] = {
                "id": nid,
                "userId": "user-demo-1",
                "name": snap.get("name") or "ESP8266 Utama (Smart AC Controller)",
                "roomLabel": "Ruangan Utama",
                "macAddress": "",
                "ipAddress": snap.get("ipAddress") or "",
                "wifiSsid": snap.get("wifiSsid"),
                "rssi": snap.get("rssi"),
                "firmwareVersion": snap.get("firmwareVersion") or "v4.0.0-esp8266-flask",
                "deviceToken": snap.get("deviceToken") or "ts_live_esp8266_utama",
                "tokenHash": snap.get("deviceToken") or "ts_live_esp8266_utama",
                "lastSeen": snap["lastSeen"],
                "temperature": snap.get("temperature") or 0,
                "humidity": snap.get("humidity") or 0,
                "pzem": snap.get("pzem"),
                "liveAcState": snap.get("liveAcState"),
                "telemetryHistory": snap.get("telemetryHistory") or [],
                "pinout": {
                    "dht22": "GPIO 21",
                    "irRx": "GPIO 18",
                    "irTx": "Multi-Channel 1–4",
                },
            }

    return list(by_id.values())


def map_db_appliance(row: Dict[str, Any]) -> Dict[str, Any]:
    default_state = {
        "power": False,
        "temp": 24,
        "mode": "cool",
        "fan": "auto",
        "swing": False,
    }
    raw_state = row.get("current_state")
    if isinstance(raw_state, dict):
        default_state.update(raw_state)
    return {
        "id": row["id"],
        "esp32Id": row["esp32_id"],
        "name": row["name"],
        "brand": row["brand"],
        "protocol": row["protocol"],
        "protocolBits": int(row.get("protocol_bits") or 216),
        "irTxPin": normalize_ir_tx_pin(row.get("ir_tx_pin")),
        "state": default_state,
        "lastUpdated": row.get("last_updated") or now_iso(),
        "lastSource": row.get("last_source") or "Web",
    }


def sync_appliances_with_live(
    appliances: List[Dict[str, Any]], nodes: List[Dict[str, Any]]
) -> List[Dict[str, Any]]:
    node_map = {n["id"]: n for n in nodes}
    count_by_hub: Dict[str, int] = {}
    proto_count_by_hub: Dict[str, int] = {}
    for app in appliances:
        count_by_hub[app["esp32Id"]] = count_by_hub.get(app["esp32Id"], 0) + 1
        proto_key = f"{app['esp32Id']}|{str(app.get('protocol') or '').strip().upper()}"
        proto_count_by_hub[proto_key] = proto_count_by_hub.get(proto_key, 0) + 1

    result = []
    for app in appliances:
        node = node_map.get(app["esp32Id"])
        live = node.get("liveAcState") if node else None
        if not node or not live or not live.get("updatedAt"):
            result.append(app)
            continue

        live_ts = parse_iso_ms(live["updatedAt"])
        app_ts = parse_iso_ms(app.get("lastUpdated"))
        if live_ts <= 0 or (app_ts > 0 and live_ts <= app_ts):
            result.append(app)
            continue

        target_app_id = live.get("applianceId")
        if target_app_id:
            if target_app_id != app["id"]:
                result.append(app)
                continue
        else:
            is_single = count_by_hub.get(app["esp32Id"], 0) == 1
            norm_proto = str(app.get("protocol") or "").strip().upper()
            proto_matches = str(live.get("protocol") or "").strip().upper() == norm_proto
            same_proto_count = proto_count_by_hub.get(f"{app['esp32Id']}|{norm_proto}", 0)
            if not is_single and (not proto_matches or same_proto_count > 1):
                result.append(app)
                continue

        updated = dict(app)
        updated["state"] = {
            **app["state"],
            "power": bool(live.get("power")),
            "temp": max(16, min(30, round(float(live.get("temp") or 24)))),
            "mode": live.get("mode") or "cool",
            "fan": live.get("fan") or "auto",
        }
        updated["lastUpdated"] = live["updatedAt"]
        result.append(updated)
    return result


def map_db_command(row: Dict[str, Any]) -> Dict[str, Any]:
    cmd: Dict[str, Any] = {
        "id": row["id"],
        "esp32Id": row.get("esp32_id") or row.get("node_id") or "",
        "esp32Name": row.get("esp32_name") or row.get("node_id") or "",
        "applianceId": row.get("appliance_id") or "",
        "applianceName": row.get("appliance_name") or row.get("command") or "",
        "source": row.get("source") or "Web",
        "actionSummary": row.get("action_summary") or row.get("command") or "Perintah AC",
        "payload": row.get("payload") or {},
        "status": row.get("status") or "pending",
        "createdAt": row.get("created_at") or now_iso(),
    }
    if row.get("latency_ms") is not None:
        cmd["latencyMs"] = row["latency_ms"]
    if row.get("executed_at"):
        cmd["executedAt"] = row["executed_at"]
    return cmd


def fetch_all_from_supabase() -> Dict[str, Any]:
    with ThreadPoolExecutor(max_workers=8) as pool:
        f_nodes = pool.submit(
            sb_select, "esp32_nodes", "*", None, "created_at.asc", None
        )
        f_dn = pool.submit(sb_select, "device_nodes", "*", None, None, None)
        f_tlogs = pool.submit(
            sb_select, "telemetry_logs", "*", None, "created_at.desc", 30
        )
        f_dht = pool.submit(
            sb_select,
            "telemetry_logs",
            "*",
            {"temperature": "not.is.null"},
            "created_at.desc",
            40,
        )
        f_pzem = pool.submit(
            sb_select,
            "telemetry_logs",
            "*",
            {"voltage": "not.is.null"},
            "created_at.desc",
            40,
        )
        f_apps = pool.submit(
            sb_select, "ac_appliances", "*", None, "created_at.asc", None
        )
        f_cmds = pool.submit(
            sb_select, "device_commands", "*", None, "created_at.desc", 50
        )
        f_ir = pool.submit(
            sb_select, "ir_learned_codes", "*", None, "created_at.desc", 10
        )

        ok_nodes, legacy_nodes, err_nodes = f_nodes.result()
        ok_dn, device_nodes, err_dn = f_dn.result()
        _, t_logs, _ = f_tlogs.result()
        _, dht_logs, _ = f_dht.result()
        _, pzem_logs, _ = f_pzem.result()
        _, apps_rows, _ = f_apps.result()
        _, cmd_rows, _ = f_cmds.result()
        _, ir_rows, _ = f_ir.result()

    if not ok_nodes and not ok_dn:
        return {
            "connected": False,
            "schemaReady": False,
            "errorMessage": err_nodes or err_dn or "Supabase connection error",
        }

    merged_nodes = merge_live_device_data(legacy_nodes, device_nodes, t_logs)

    raw_tel_map: Dict[str, Dict[str, Any]] = {}
    for r in t_logs + dht_logs + pzem_logs:
        rid = str(r.get("id"))
        if rid not in raw_tel_map:
            raw_tel_map[rid] = r

    telemetry_history_logs = []
    for row in sorted(
        raw_tel_map.values(),
        key=lambda x: parse_iso_ms(x.get("created_at")),
        reverse=True,
    ):
        telemetry_history_logs.append(
            {
                "id": str(row.get("id")),
                "nodeId": row.get("node_id") or "esp8266-utama",
                "temperature": parse_optional_float(row.get("temperature")),
                "humidity": parse_optional_float(row.get("humidity")),
                "voltage": parse_optional_float(row.get("voltage")),
                "current": parse_optional_float(row.get("current")),
                "power": parse_optional_float(row.get("power")),
                "energy": parse_optional_float(row.get("energy")),
                "frequency": parse_optional_float(row.get("frequency")),
                "pf": parse_optional_float(row.get("power_factor")),
                "rssi": row.get("rssi") if isinstance(row.get("rssi"), int) else None,
                "acPower": row.get("ac_power")
                if isinstance(row.get("ac_power"), bool)
                else None,
                "acTemp": row.get("ac_temp")
                if isinstance(row.get("ac_temp"), int)
                else None,
                "acMode": row.get("ac_mode"),
                "acProtocol": row.get("ac_protocol"),
                "createdAt": row.get("created_at") or now_iso(),
            }
        )

    seen_ir = set()
    learned_ir_codes = []
    for row in ir_rows:
        proto = str(row.get("protocol") or "UNKNOWN").strip().upper()
        raw_hex = str(row.get("raw_hex") or "").strip()
        bits = int(row.get("bits") or 0)
        dedup_key = f"{row.get('node_id')}|{proto}|{bits}|{raw_hex.upper()}"
        if dedup_key not in seen_ir:
            seen_ir.add(dedup_key)
            item = {
                "id": str(row.get("id")),
                "nodeId": row.get("node_id") or "esp8266-utama",
                "protocol": proto,
                "rawHex": raw_hex,
                "bits": bits,
                "createdAt": row.get("created_at") or now_iso(),
            }
            if row.get("raw_data"):
                item["rawData"] = row["raw_data"]
            learned_ir_codes.append(item)

    appliances = sync_appliances_with_live(
        [map_db_appliance(r) for r in apps_rows], merged_nodes
    )
    commands = [map_db_command(r) for r in cmd_rows]

    return {
        "connected": True,
        "schemaReady": True,
        "esp32Nodes": merged_nodes,
        "appliances": appliances,
        "commands": commands,
        "learnedIrCodes": learned_ir_codes,
        "telemetryHistoryLogs": telemetry_history_logs,
    }


def upsert_appliance_in_supabase(app_obj: Dict[str, Any]) -> Tuple[bool, Optional[str]]:
    payload = {
        "id": app_obj["id"],
        "esp32_id": app_obj["esp32Id"],
        "name": app_obj["name"],
        "brand": app_obj["brand"],
        "protocol": app_obj["protocol"],
        "protocol_bits": app_obj.get("protocolBits", 216),
        "ir_tx_pin": normalize_ir_tx_pin(app_obj.get("irTxPin")),
        "current_state": app_obj.get("state") or {},
        "last_source": app_obj.get("lastSource") or "Web",
        "last_updated": app_obj.get("lastUpdated") or now_iso(),
    }
    return sb_upsert("ac_appliances", payload, "id")


def insert_command_in_supabase(
    cmd_obj: Dict[str, Any], firmware_command: str = "set_ac"
) -> Tuple[bool, Optional[str]]:
    payload = {
        "id": cmd_obj["id"],
        "esp32_id": cmd_obj["esp32Id"],
        "node_id": cmd_obj["esp32Id"],
        "command": firmware_command,
        "esp32_name": cmd_obj.get("esp32Name") or "",
        "appliance_id": cmd_obj.get("applianceId") or None,
        "appliance_name": cmd_obj.get("applianceName") or "",
        "source": cmd_obj.get("source") or "Web",
        "action_summary": cmd_obj.get("actionSummary") or "",
        "payload": cmd_obj.get("payload") or {},
        "status": cmd_obj.get("status") or "pending",
        "latency_ms": cmd_obj.get("latencyMs"),
        "created_at": cmd_obj.get("createdAt") or now_iso(),
        "executed_at": cmd_obj.get("executedAt"),
    }
    ok, err = sb_upsert("device_commands", payload, "id")
    if not ok and err and "column" in err.lower():
        payload.pop("node_id", None)
        payload.pop("command", None)
        return sb_upsert("device_commands", payload, "id")
    return ok, err


def build_full_state_payload(
    appliance: Dict[str, Any], next_state: Dict[str, Any]
) -> Dict[str, Any]:
    cur = appliance.get("state") or {}
    raw_temp = next_state.get("temp", cur.get("temp", 24))
    safe_temp = max(16, min(30, round(float(raw_temp))))
    return {
        "power": bool(next_state.get("power", cur.get("power", False))),
        "temp": safe_temp,
        "mode": normalize_ac_mode(next_state.get("mode", cur.get("mode", "cool"))),
        "fan": normalize_fan_speed(next_state.get("fan", cur.get("fan", "auto"))),
        "swing": bool(next_state.get("swing", cur.get("swing", False))),
        "protocol": appliance.get("protocol") or "COOLIX",
        "protocolBits": int(appliance.get("protocolBits") or 24),
        "freqKhz": 38,
        "gpioTx": normalize_ir_tx_pin(appliance.get("irTxPin")),
        "iracClass": "IRac",
    }


# ============================================================================
# Routes
# ============================================================================
@app.route("/", methods=["GET"])
@app.route("/health", methods=["GET"])
def health_check():
    return jsonify(
        {
            "ok": True,
            "service": "ThermoSync IoT Python Flask API",
            "supabase_url": SUPABASE_URL,
            "endpoints": ["/api/esp", "/api/iot"],
        }
    )


@app.route("/api/esp", methods=["GET", "POST"])
def api_esp():
    if request.method == "GET":
        node_id = (
            request.args.get("node_id")
            or request.args.get("esp32_id")
            or "esp8266-utama"
        ).strip()

        touch_live_presence(node_id=node_id)

        mem_cmds = take_pending_commands_mem(node_id)
        with _store_lock:
            active_mem_ids = {
                c["id"] for c in _pending_queue.get(node_id, [])
            }
            seen_ids = set(active_mem_ids) | set(_executed_ids.keys())
        combined = list(mem_cmds)

        now_s = time.time()
        last_sync = _last_supabase_node_sync.get(node_id, 0.0)
        if now_s - last_sync >= 20.0:
            _last_supabase_node_sync[node_id] = now_s
            sb_update(
                "device_nodes",
                {"node_id": f"eq.{node_id}"},
                {"status": "online", "last_seen": now_iso()},
            )

        ok_pend, pending_rows, _ = sb_select(
            "device_commands",
            select="id,node_id,esp32_id,command,payload,created_at",
            filters={
                "or": f"(node_id.eq.{node_id},esp32_id.eq.{node_id})",
                "status": "eq.pending",
            },
            order="created_at.asc",
            limit=3,
        )
        if ok_pend and pending_rows:
            for row in pending_rows:
                cid = str(row["id"])
                if cid not in seen_ids:
                    seen_ids.add(cid)
                    item = {
                        "id": cid,
                        "nodeId": node_id,
                        "command": row.get("command") or "set_ac",
                        "payload": row.get("payload")
                        if isinstance(row.get("payload"), dict)
                        else {},
                        "createdAt": str(row.get("created_at") or now_iso()),
                    }
                    enqueue_command_mem(
                        cid, node_id, item["command"], item["payload"], item["createdAt"]
                    )
                    combined.append(item)

        compact_list = []
        for item in combined:
            pl = item.get("payload") or {}
            compact_pl: Dict[str, Any] = {}
            if pl.get("protocol"):
                compact_pl["protocol"] = pl["protocol"]
            if isinstance(pl.get("power"), bool):
                compact_pl["power"] = pl["power"]
            if isinstance(pl.get("temp"), (int, float)):
                compact_pl["temp"] = int(pl["temp"])
            if pl.get("mode"):
                compact_pl["mode"] = pl["mode"]
            if pl.get("fan"):
                compact_pl["fan"] = pl["fan"]
            if isinstance(pl.get("swing"), bool):
                compact_pl["swing"] = pl["swing"]
            if pl.get("raw_data"):
                compact_pl["raw_data"] = pl["raw_data"]

            compact_list.append(
                {
                    "id": item["id"],
                    "command": item["command"],
                    "payload": compact_pl,
                }
            )

        resp = make_response(jsonify(compact_list), 200)
        resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        return resp

    # POST /api/esp
    body = request.get_json(silent=True) or {}
    action = str(body.get("action") or "").strip()
    node_id = str(body.get("node_id") or body.get("esp32Id") or "esp8266-utama").strip()

    if action == "heartbeat":
        name = str(body.get("name") or "ESP8266 Utama (Smart AC Controller)").strip()
        device_token = str(body.get("device_token") or "ts_live_esp8266_utama").strip()
        firmware_version = str(
            body.get("firmware_version") or "v4.0.0-esp8266-flask"
        ).strip()
        ip_address = str(body.get("ip_address") or "").strip()
        wifi_ssid = str(body.get("wifi_ssid") or "").strip()
        rssi = parse_optional_float(body.get("rssi"))

        touch_live_presence(
            node_id=node_id,
            name=name,
            device_token=device_token,
            firmware_version=firmware_version,
            ip_address=ip_address,
            wifi_ssid=wifi_ssid,
            rssi=rssi,
        )

        ok, err = sb_upsert(
            "device_nodes",
            {
                "node_id": node_id,
                "name": name,
                "device_token": device_token,
                "firmware_version": firmware_version,
                "ip_address": ip_address,
                "wifi_ssid": wifi_ssid,
                "status": "online",
                "last_seen": now_iso(),
            },
            "node_id",
        )
        if ok:
            _last_supabase_node_sync[node_id] = time.time()

        res = {"ok": True, "action": "heartbeat", "node_id": node_id, "persisted": ok}
        if err:
            res["error"] = err
        return jsonify(res)

    if action == "telemetry":
        temperature = parse_optional_float(body.get("temperature"))
        humidity = parse_optional_float(body.get("humidity"))
        voltage = parse_optional_float(body.get("voltage"))
        current = parse_optional_float(body.get("current"))
        power = parse_optional_float(body.get("power"))
        energy = parse_optional_float(body.get("energy"))
        frequency = parse_optional_float(body.get("frequency"))
        power_factor = parse_optional_float(body.get("power_factor") or body.get("pf"))
        rssi = parse_optional_float(body.get("rssi"))
        ip_address = (
            str(body["ip_address"]).strip() if isinstance(body.get("ip_address"), str) else None
        )
        wifi_ssid = (
            str(body["wifi_ssid"]).strip() if isinstance(body.get("wifi_ssid"), str) else None
        )
        firmware_version = (
            str(body["firmware_version"]).strip()
            if isinstance(body.get("firmware_version"), str)
            else None
        )
        ac_power = body["ac_power"] if isinstance(body.get("ac_power"), bool) else None
        ac_temp = parse_optional_float(body.get("ac_temp"))
        ac_mode = (
            str(body["ac_mode"]).strip() if isinstance(body.get("ac_mode"), str) else None
        )
        ac_fan = (
            str(body["ac_fan"]).strip() if isinstance(body.get("ac_fan"), str) else None
        )
        ac_protocol = (
            str(body["ac_protocol"]).strip().upper()
            if isinstance(body.get("ac_protocol"), str)
            else None
        )

        record_live_telemetry(
            node_id=node_id,
            firmware_version=firmware_version,
            ip_address=ip_address,
            wifi_ssid=wifi_ssid,
            rssi=rssi,
            temperature=temperature,
            humidity=humidity,
            voltage=voltage,
            current=current,
            power=power,
            energy=energy,
            frequency=frequency,
            power_factor=power_factor,
            ac_power=ac_power,
            ac_temp=ac_temp,
            ac_mode=ac_mode,
            ac_fan=ac_fan,
            ac_protocol=ac_protocol,
        )

        ok_log, err_log = sb_insert(
            "telemetry_logs",
            {
                "node_id": node_id,
                "temperature": temperature,
                "humidity": humidity,
                "voltage": voltage,
                "current": current,
                "power": power,
                "energy": energy,
                "frequency": frequency,
                "power_factor": power_factor,
                "rssi": int(rssi) if rssi is not None else None,
                "ac_power": ac_power,
                "ac_temp": int(ac_temp) if ac_temp is not None else None,
                "ac_mode": ac_mode,
                "ac_fan": ac_fan,
                "ac_protocol": ac_protocol,
            },
        )

        node_upsert: Dict[str, Any] = {
            "node_id": node_id,
            "status": "online",
            "last_seen": now_iso(),
        }
        if ip_address:
            node_upsert["ip_address"] = ip_address
        if wifi_ssid:
            node_upsert["wifi_ssid"] = wifi_ssid
        if firmware_version:
            node_upsert["firmware_version"] = firmware_version
        sb_upsert("device_nodes", node_upsert, "node_id")
        _last_supabase_node_sync[node_id] = time.time()

        res = {"ok": True, "action": "telemetry", "node_id": node_id, "persisted": ok_log}
        if err_log:
            res["error"] = err_log
        return jsonify(res)

    if action == "ack_command":
        command_id = str(body.get("command_id") or body.get("id") or "").strip()
        if not command_id:
            return jsonify({"ok": False, "error": "command_id wajib diisi"}), 400

        acknowledge_command_mem(command_id, node_id)
        touch_live_presence(node_id=node_id)

        ok, err = sb_update(
            "device_commands",
            {"id": f"eq.{command_id}"},
            {"status": "executed", "executed_at": now_iso()},
        )
        res = {
            "ok": True,
            "action": "ack_command",
            "command_id": command_id,
            "status": "executed",
            "persisted": ok,
        }
        if err:
            res["error"] = err
        return jsonify(res)

    if action == "learned_ir":
        protocol = str(body.get("protocol") or "UNKNOWN").strip().upper()
        raw_hex = str(body.get("raw_hex") or "").strip()
        bits = int(body.get("bits") or 0)
        raw_data = (
            str(body["raw_data"]).strip() if isinstance(body.get("raw_data"), str) else None
        )

        touch_live_presence(node_id=node_id)
        duplicate = False

        with _store_lock:
            ir_list = _live_learned_ir.setdefault(node_id, [])
            for c in ir_list:
                if (
                    c["protocol"].upper() == protocol
                    and c["rawHex"].upper() == raw_hex.upper()
                    and c["bits"] == bits
                ):
                    duplicate = True
                    break
            if not duplicate:
                created = {
                    "id": f"live-ir-{int(time.time() * 1000)}",
                    "nodeId": node_id,
                    "protocol": protocol,
                    "rawHex": raw_hex,
                    "bits": bits,
                    "createdAt": now_iso(),
                }
                if raw_data:
                    created["rawData"] = raw_data
                _live_learned_ir[node_id] = ([created] + ir_list)[:20]

        ok_check, existing_rows, _ = sb_select(
            "ir_learned_codes",
            select="id",
            filters={
                "node_id": f"eq.{node_id}",
                "protocol": f"eq.{protocol}",
                "raw_hex": f"eq.{raw_hex}",
            },
            limit=1,
        )
        if ok_check and existing_rows:
            duplicate = True
            persisted, err = True, None
        else:
            ins_payload: Dict[str, Any] = {
                "node_id": node_id,
                "protocol": protocol,
                "raw_hex": raw_hex,
                "bits": bits,
            }
            if raw_data:
                ins_payload["raw_data"] = raw_data
            persisted, err = sb_insert("ir_learned_codes", ins_payload)

        res = {
            "ok": True,
            "action": "learned_ir",
            "node_id": node_id,
            "protocol": protocol,
            "raw_hex": raw_hex,
            "bits": bits,
            "duplicate": duplicate,
            "persisted": persisted,
        }
        if err:
            res["error"] = err
        return jsonify(res)

    # Fallback direct command enqueue
    cmd_type = str(body.get("command") or "set_ac")
    payload = body.get("payload") if isinstance(body.get("payload"), dict) else {}
    cmd_id = str(body.get("id") or f"cmd-direct-{int(time.time() * 1000)}")
    created_at = now_iso()
    enqueue_command_mem(cmd_id, node_id, cmd_type, payload, created_at)
    return jsonify(
        {
            "ok": True,
            "queued": {
                "id": cmd_id,
                "nodeId": node_id,
                "command": cmd_type,
                "payload": payload,
                "createdAt": created_at,
            },
        }
    )


@app.route("/api/iot", methods=["GET", "POST"])
def api_iot():
    if request.method == "GET":
        snap = fetch_all_from_supabase()
        if not snap.get("schemaReady"):
            return jsonify(
                {
                    "ok": False,
                    "source": "unavailable",
                    "supabase": {
                        "connected": snap.get("connected", False),
                        "schemaReady": False,
                        "message": snap.get("errorMessage"),
                    },
                    "timestamp": now_iso(),
                    "esp32Nodes": [],
                    "appliances": [],
                    "commands": [],
                    "learnedIrCodes": [],
                    "telemetryHistoryLogs": [],
                }
            )

        # Merge live learned IR codes in memory if not yet returned by Supabase
        db_learned = snap.get("learnedIrCodes") or []
        seen_ir = {
            f"{c['nodeId']}|{c['protocol'].upper()}|{c['bits']}|{c['rawHex'].upper()}"
            for c in db_learned
        }
        merged_learned = list(db_learned)
        with _store_lock:
            for lst in _live_learned_ir.values():
                for c in lst:
                    k = f"{c['nodeId']}|{c['protocol'].upper()}|{c['bits']}|{c['rawHex'].upper()}"
                    if k not in seen_ir:
                        seen_ir.add(k)
                        merged_learned.insert(0, c)

        return jsonify(
            {
                "ok": True,
                "source": "supabase",
                "supabase": {"connected": True, "schemaReady": True},
                "timestamp": now_iso(),
                "esp32Nodes": snap["esp32Nodes"],
                "appliances": snap["appliances"],
                "commands": snap["commands"],
                "learnedIrCodes": merged_learned,
                "telemetryHistoryLogs": snap["telemetryHistoryLogs"],
            }
        )

    # POST /api/iot
    body = request.get_json(silent=True) or {}
    action = body.get("action")

    if action == "queue_command":
        appliance_id = body.get("applianceId")
        appliance_snap = body.get("applianceSnapshot")
        node_snap = body.get("nodeSnapshot")
        next_state = body.get("nextState") or {}
        override_protocol = body.get("protocol")
        override_brand = body.get("brand")
        override_bits = body.get("protocolBits")
        source = body.get("source") or "Web"

        snap = fetch_all_from_supabase()
        base_appliance = next(
            (a for a in (snap.get("appliances") or []) if a["id"] == appliance_id),
            appliance_snap,
        )
        if not base_appliance:
            return jsonify({"error": "Perangkat AC tidak ditemukan"}), 404

        appliance = dict(base_appliance)
        if override_protocol:
            appliance["protocol"] = str(override_protocol).strip().upper()
        if override_brand:
            appliance["brand"] = override_brand
        if isinstance(override_bits, (int, float)) and override_bits > 0:
            appliance["protocolBits"] = int(override_bits)

        esp32 = next(
            (
                e
                for e in (snap.get("esp32Nodes") or [])
                if e["id"] == appliance["esp32Id"]
            ),
            node_snap,
        )
        if not esp32:
            return jsonify({"error": "Unit ESP8266 tidak ditemukan"}), 404

        payload = build_full_state_payload(appliance, next_state)
        ts = now_iso()
        cmd_id = f"cmd-{int(time.time() * 1000)}-{int(time.time_ns() % 1000)}"
        summary = (
            f"Remote Fisik: {format_command_summary(payload)}"
            if source == "Remote Fisik"
            else f"[{payload['protocol']}] {format_command_summary(payload)}"
        )

        command_obj = {
            "id": cmd_id,
            "esp32Id": esp32["id"],
            "esp32Name": esp32["name"],
            "applianceId": appliance["id"],
            "applianceName": appliance["name"],
            "source": source,
            "actionSummary": summary,
            "payload": payload,
            "status": "pending",
            "createdAt": ts,
        }
        updated_appliance = {
            **appliance,
            "state": {
                "power": payload["power"],
                "temp": payload["temp"],
                "mode": payload["mode"],
                "fan": payload["fan"],
                "swing": payload["swing"],
            },
            "lastUpdated": ts,
            "lastSource": source,
        }

        enqueue_command_mem(cmd_id, esp32["id"], "set_ac", payload, ts)
        sb_update(
            "device_commands",
            {
                "esp32_id": f"eq.{esp32['id']}",
                "appliance_id": f"eq.{appliance['id']}",
                "status": "eq.pending",
            },
            {"status": "timeout"},
        )
        ok, err = insert_command_in_supabase(command_obj, "set_ac")

        return jsonify(
            {
                "ok": ok,
                "persisted": ok,
                "error": err,
                "command": command_obj,
                "appliance": updated_appliance,
            }
        )

    if action == "check_command_status":
        command_id = body.get("commandId")
        target_appliance = body.get("targetAppliance")
        mark_timeout = bool(body.get("markTimeout"))

        if not command_id:
            return jsonify({"error": "commandId wajib diisi"}), 400

        with _store_lock:
            is_exec_mem = command_id in _executed_ids

        if is_exec_mem:
            if (
                isinstance(target_appliance, dict)
                and target_appliance.get("id")
                and target_appliance.get("esp32Id")
            ):
                upsert_appliance_in_supabase(
                    {**target_appliance, "lastUpdated": now_iso()}
                )
            return jsonify(
                {
                    "ok": True,
                    "commandId": command_id,
                    "status": "executed",
                    "executedAt": now_iso(),
                }
            )

        ok, rows, err = sb_select(
            "device_commands",
            select="id,status,executed_at",
            filters={"id": f"eq.{command_id}"},
            limit=1,
        )
        if not ok:
            return jsonify({"ok": False, "error": err, "status": "pending"}), 500

        row = rows[0] if rows else None
        status_val = (row.get("status") if row else None) or "pending"

        if status_val == "executed":
            if (
                isinstance(target_appliance, dict)
                and target_appliance.get("id")
                and target_appliance.get("esp32Id")
            ):
                upsert_appliance_in_supabase(
                    {**target_appliance, "lastUpdated": now_iso()}
                )
            return jsonify(
                {
                    "ok": True,
                    "commandId": command_id,
                    "status": "executed",
                    "executedAt": (row or {}).get("executed_at") or now_iso(),
                }
            )

        if mark_timeout and status_val == "pending":
            sb_update(
                "device_commands",
                {"id": f"eq.{command_id}"},
                {"status": "timeout"},
            )
            return jsonify({"ok": True, "commandId": command_id, "status": "timeout"})

        return jsonify({"ok": True, "commandId": command_id, "status": status_val})

    if action == "hardware_command":
        esp32_id = body.get("esp32Id")
        esp32_name = body.get("esp32Name") or esp32_id
        fw_cmd = body.get("firmwareCommand")
        raw_data = body.get("rawData")

        if not esp32_id or fw_cmd not in (
            "reset_energy",
            "learn_ir",
            "stop_learn_ir",
            "replay_ir",
            "test_ir",
        ):
            return jsonify({"error": "Perintah perangkat tidak valid"}), 400

        ts = now_iso()
        cmd_id = f"cmd-hw-{int(time.time() * 1000)}-{int(time.time_ns() % 1000)}"
        summary_map = {
            "reset_energy": "Reset Pemakaian Listrik (kWh)",
            "test_ir": "Tes Sinyal ke AC",
            "replay_ir": "Pancar Ulang Sinyal Remote",
            "stop_learn_ir": "Hentikan Scan Remote",
            "learn_ir": "Scan Sinyal Remote",
        }
        payload: Dict[str, Any] = {
            "power": True,
            "temp": 24,
            "mode": "cool",
            "fan": "auto",
            "swing": False,
            "protocol": "COOLIX",
            "protocolBits": 24,
            "freqKhz": 38,
            "gpioTx": 23,
            "iracClass": "IRac",
        }
        if raw_data:
            payload["raw_data"] = raw_data

        command_obj = {
            "id": cmd_id,
            "esp32Id": esp32_id,
            "esp32Name": esp32_name,
            "applianceId": "",
            "applianceName": (
                "Monitoring Listrik AC"
                if fw_cmd == "reset_energy"
                else "Pemancar Sinyal AC"
                if fw_cmd in ("test_ir", "replay_ir")
                else "Sensor Remote AC"
            ),
            "source": "Web" if fw_cmd == "reset_energy" else "Scanner",
            "actionSummary": summary_map[fw_cmd],
            "payload": payload,
            "status": "pending",
            "createdAt": ts,
        }

        enqueue_command_mem(cmd_id, esp32_id, fw_cmd, payload, ts)
        sb_update(
            "device_commands",
            {"esp32_id": f"eq.{esp32_id}", "status": "eq.pending"},
            {"status": "timeout"},
        )
        ok, err = insert_command_in_supabase(command_obj, fw_cmd)
        return jsonify(
            {"ok": ok, "persisted": ok, "error": err, "command": command_obj}
        )

    if action == "test_ir_signal":
        esp32_id = body.get("esp32Id")
        esp32_name = body.get("esp32Name") or esp32_id
        brand = body.get("brand") or ""
        protocol = body.get("protocol") or ""
        bits = int(body.get("bits") or 24)
        power = bool(body.get("power", True))
        temp = max(16, min(30, round(float(body.get("temp", 24)))))
        mode = normalize_ac_mode(body.get("mode", "cool"))
        fan = normalize_fan_speed(body.get("fan", "auto"))
        swing = bool(body.get("swing", False))
        label = body.get("label")

        if not esp32_id or not protocol:
            return (
                jsonify({"error": "esp32Id dan protocol wajib diisi untuk uji IR."}),
                400,
            )

        ts = now_iso()
        cmd_id = f"cmd-test-{int(time.time() * 1000)}-{int(time.time_ns() % 1000)}"
        payload = {
            "power": power,
            "temp": temp,
            "mode": mode,
            "fan": fan,
            "swing": swing,
            "protocol": str(protocol).upper(),
            "protocolBits": bits,
            "freqKhz": 38,
            "gpioTx": 23,
            "iracClass": "IRac",
        }
        command_obj = {
            "id": cmd_id,
            "esp32Id": esp32_id,
            "esp32Name": esp32_name,
            "applianceId": "",
            "applianceName": f"Tes Scanner ({brand or protocol})",
            "source": "Scanner",
            "actionSummary": label
            or f"Tes IR {protocol} · {'ON' if power else 'OFF'} · {temp}°C",
            "payload": payload,
            "status": "pending",
            "createdAt": ts,
        }

        enqueue_command_mem(cmd_id, esp32_id, "set_ac", payload, ts)
        sb_update(
            "device_commands",
            {"esp32_id": f"eq.{esp32_id}", "status": "eq.pending"},
            {"status": "timeout"},
        )
        ok, err = insert_command_in_supabase(command_obj, "set_ac")
        return jsonify(
            {"ok": ok, "persisted": ok, "error": err, "command": command_obj}
        )

    if action == "upsert_node":
        node = body.get("node")
        if not isinstance(node, dict) or not node.get("id") or not node.get("name"):
            return jsonify({"error": "Data perangkat ESP8266 tidak lengkap"}), 400

        db_payload: Dict[str, Any] = {
            "id": node["id"],
            "user_id": node.get("userId") or "user-demo-1",
            "name": node["name"],
            "room_label": node.get("roomLabel") or "",
            "mac_address": node.get("macAddress") or "",
            "ip_address": node.get("ipAddress") or "",
            "firmware_version": node.get("firmwareVersion") or "v4.0.0-esp8266-flask",
            "device_token": node.get("deviceToken") or "",
            "token_hash": node.get("tokenHash") or "",
            "last_seen": node.get("lastSeen") or now_iso(),
            "temperature": round(float(node.get("temperature") or 0), 1),
            "humidity": round(float(node.get("humidity") or 0)),
            "telemetry_history": node.get("telemetryHistory") or [],
        }
        if isinstance(node.get("pzem"), dict):
            pzem = node["pzem"]
            db_payload.update(
                {
                    "voltage": pzem.get("voltage"),
                    "current": pzem.get("current"),
                    "power": pzem.get("power"),
                    "energy": pzem.get("energy"),
                    "frequency": pzem.get("frequency"),
                    "pf": pzem.get("pf"),
                }
            )
        ok, err = sb_upsert("esp32_nodes", db_payload, "id")
        if not ok and err and "column" in err.lower() and isinstance(node.get("pzem"), dict):
            for col in ("voltage", "current", "power", "energy", "frequency", "pf"):
                db_payload.pop(col, None)
            ok, err = sb_upsert("esp32_nodes", db_payload, "id")
        return jsonify({"ok": ok, "persisted": ok, "error": err, "node": node})

    if action == "delete_node":
        esp32_id = body.get("esp32Id")
        if not esp32_id:
            return jsonify({"error": "esp32Id wajib diisi"}), 400
        with _store_lock:
            _live_nodes.pop(str(esp32_id), None)
        ok, err = sb_delete("esp32_nodes", {"id": f"eq.{esp32_id}"})
        sb_delete("device_nodes", {"node_id": f"eq.{esp32_id}"})
        return jsonify({"ok": ok, "persisted": ok, "error": err})

    if action == "upsert_appliance":
        appliance = body.get("appliance")
        command = body.get("command")
        if (
            not isinstance(appliance, dict)
            or not appliance.get("id")
            or not appliance.get("esp32Id")
        ):
            return jsonify({"error": "Data unit AC tidak lengkap"}), 400

        ok, err = upsert_appliance_in_supabase(appliance)
        if isinstance(command, dict) and command.get("id"):
            enqueue_command_mem(
                command["id"],
                appliance["esp32Id"],
                "set_ac",
                command.get("payload") or {},
                command.get("createdAt") or now_iso(),
            )
            insert_command_in_supabase(command, "set_ac")

        return jsonify(
            {"ok": ok, "persisted": ok, "error": err, "appliance": appliance}
        )

    if action == "delete_appliance":
        appliance_id = body.get("applianceId")
        ok, err = sb_delete("ac_appliances", {"id": f"eq.{appliance_id}"})
        return jsonify({"ok": ok, "persisted": ok, "error": err})

    if action == "clear_history":
        esp32_ids = body.get("esp32Ids")
        if isinstance(esp32_ids, list) and esp32_ids:
            joined = ",".join(f'"{str(x)}"' for x in esp32_ids)
            ok, err = sb_delete("device_commands", {"esp32_id": f"in.({joined})"})
            return jsonify({"ok": ok, "error": err})
        return jsonify({"ok": True})

    if action == "delete_learned_ir":
        code_id = body.get("codeId")
        node_id = body.get("nodeId")
        protocol = body.get("protocol")
        raw_hex = body.get("rawHex")
        if not code_id:
            return jsonify({"error": "codeId wajib diisi"}), 400

        with _store_lock:
            if node_id and node_id in _live_learned_ir:
                _live_learned_ir[node_id] = [
                    c
                    for c in _live_learned_ir[node_id]
                    if str(c.get("id")) != str(code_id)
                    and not (
                        protocol
                        and raw_hex
                        and c.get("protocol", "").upper() == str(protocol).upper()
                        and c.get("rawHex", "").upper() == str(raw_hex).upper()
                    )
                ]

        ok, err = sb_delete("ir_learned_codes", {"id": f"eq.{code_id}"})
        if node_id and protocol and raw_hex:
            sb_delete(
                "ir_learned_codes",
                {
                    "node_id": f"eq.{node_id}",
                    "protocol": f"eq.{protocol}",
                    "raw_hex": f"eq.{raw_hex}",
                },
            )
        return jsonify({"ok": ok, "error": err})

    return jsonify({"error": "Action tidak dikenali"}), 400


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    app.run(host="0.0.0.0", port=port, debug=False)
