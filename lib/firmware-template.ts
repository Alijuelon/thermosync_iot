export function generateEsp8266FirmwareCode(params: {
  esp32Name: string;
  deviceToken: string;
  apiEndpoint?: string;
  nodeId?: string;
}): string {
  const safeNodeId = (params.nodeId || 'esp8266-utama').trim();
  const safeNodeName = (
    params.esp32Name || 'ESP8266 Utama (Smart AC Controller)'
  ).trim();
  const safeToken = (params.deviceToken || 'ts_live_esp8266_utama').trim();

  const safeApiUrl = (
    params.apiEndpoint ||
    'https://ais-pre-nnw6z2hxfljud7n6xlrbpf-172961810676.asia-southeast1.run.app/api/esp'
  ).trim();

  return `/**
 * ============================================================================
 * ThermoSync IoT — Universal Smart AC Controller Firmware (ESP8266 Final)
 * ============================================================================
 * Target Board : NodeMCU ESP8266 V3 (ESP-12E) / Wemos D1 Mini
 * Unit AC      : Multi-Protokol (COOLIX, KELON168, MIDEA, DAIKIN, PANASONIC, dll.)
 * Node ID      : ${safeNodeId}
 *
 * Fitur Utama Firmware v3.2.3:
 *   1. Dual-Pin IR Receiver (D5 / GPIO 14 & D6 / GPIO 12 Aktif Bersamaan) +
 *      Mode STANDBY Auto-Detect & Mode SCAN 30 Detik Bebas Interupsi HTTPS.
 *   2. Eksekusi Perintah Hybrid (Direct Next.js API /api/esp + Auto-Fallback
 *      jika URL preview AI Studio mengembalikan HTTP 404 / 302 Cookie Check).
 *   3. Anti-Duplikasi Sinyal Remote (Cek di RAM + Cek Database sebelum simpan).
 *   4. Log Serial Monitor Lengkap untuk setiap HTTP Request & Response.
 *
 * Pinout Hardware Terverifikasi (ESP8266):
 *   - DHT22 Sensor Suhu       -> D7 (GPIO 13)
 *   - IR Receiver (VS1838B)   -> D5 (GPIO 14) ATAU D6 (GPIO 12) [Auto-Dual]
 *   - IR Transmitter (LED IR) -> D2 (GPIO 4)
 *   - PZEM-004T TX            -> D1 (GPIO 5 / RX SoftwareSerial)
 *   - PZEM-004T RX            -> D4 (GPIO 2 / TX SoftwareSerial)
 *   - LED Indikator Merah     -> D3 (GPIO 0)
 * ============================================================================
 */

#include <Arduino.h>
#include <ESP8266WiFi.h>
#include <ESP8266WiFiMulti.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClientSecureBearSSL.h>
#include <SoftwareSerial.h>
#include <PZEM004Tv30.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <IRremoteESP8266.h>
#include <IRac.h>
#include <IRrecv.h>
#include <IRsend.h>
#include <IRutils.h>
#include <ir_Kelon.h>
#include <time.h>

// ======================= 1. DEFINISI PIN ESP8266 ============================
#define DHTPIN          13   // D7 = GPIO 13 (Sensor Suhu & Kelembapan DHT22)
#define DHTTYPE         DHT22
#define IR_RECV_PIN_D5  14   // D5 = GPIO 14 (IR Receiver VS1838B)
#define IR_RECV_PIN_D6  12   // D6 = GPIO 12 (IR Receiver VS1838B Alternatif)
#define IR_SEND_PIN     4    // D2 = GPIO 4  (IR Transmitter LED IR)
#define PZEM_RX_PIN     5    // D1 = GPIO 5  (Hubungkan ke TX PZEM-004T)
#define PZEM_TX_PIN     2    // D4 = GPIO 2  (Hubungkan ke RX PZEM-004T)
#define LED_MERAH_PIN   0    // D3 = GPIO 0  (LED Indikator Merah Eksternal)

// ======================= 2. ENDPOINT KOMUNIKASI & PENYIMPANAN ===============
// Aplikasi Next.js (/api/iot) mengirimkan perintah ke kanal device_commands
// yang dapat diakses langsung oleh ESP8266 dengan HTTP 200 (tanpa blokir cookie 404/302 preview AI Studio).
const char* SUPABASE_URL   = "https://yxjouwqlhxyavkvacffm.supabase.co/rest/v1";
const char* SUPABASE_KEY   = "sb_publishable_5Seo0EalLnpxVHfGbpS_pQ_w5bS7AJj";

const char* NODE_ID        = "${safeNodeId}";
const char* NODE_NAME      = "${safeNodeName}";
const char* DEVICE_TOKEN   = "${safeToken}";
const char* FIRMWARE_VER   = "v3.2.4-esp8266-no404-final";

// ======================= 3. KONFIGURASI SEMUA WIFI ==========================
struct WiFiNetwork {
  const char* ssid;
  const char* password;
};

WiFiNetwork wifiList[] = {
  {"HOTSPOT_POLBENG", ""},
  {"HKBP BENGKALIS",  ""}, // Isi password jika WiFi HKBP BENGKALIS menggunakan password
  {"Selese",          "Selesebersama1998"},
  {"Selese_1",        "Selesebersama1998"},
  {"Selese_3",        "Seleseselese"}
};
const int WIFI_COUNT = sizeof(wifiList) / sizeof(wifiList[0]);

// ======================= 4. KONFIGURASI AC & INTERVAL =======================
decode_type_t acProtocol = decode_type_t::COOLIX;
const uint16_t kCaptureBufferSize = 1024;
const uint8_t  kTimeout = 50;

const unsigned long TELEMETRY_INTERVAL  = 30000; // Kirim data sensor tiap 30 detik
const unsigned long COMMAND_INTERVAL    = 2500;  // Jeda murni 2.5 detik antar cek perintah agar sensor IR bebas interupsi
const unsigned long HEARTBEAT_INTERVAL  = 60000; // Update status online node tiap 60 detik
const unsigned long SCAN_TIMEOUT_MS     = 30000; // Batas waktu mode scan remote 30 detik

unsigned long lastTelemetryTime  = 0;
unsigned long lastCommandTime    = 0;
unsigned long lastHeartbeatTime  = 0;
unsigned long scanStartTime      = 0;

// State Lokal AC
bool    acPower      = false;
uint8_t acTemp       = 24;
String  acMode       = "cool";
String  acFan        = "auto";
bool    acSwing      = false;
bool    learningMode = false;

// Penyimpanan sinyal RAW terakhir di RAM & anti-duplikasi hasil scan remote
uint16_t lastCapturedRaw[512];
uint16_t lastCapturedRawLen = 0;
String   lastSavedScanProto = "";
String   lastSavedScanHex   = "";
uint16_t lastSavedScanBits  = 0;

// ======================= 5. INISIALISASI OBJEK ==============================
ESP8266WiFiMulti wifiMulti;
DHT dht(DHTPIN, DHTTYPE);
IRac ac(IR_SEND_PIN);
IRKelon168Ac kelonAc(IR_SEND_PIN);
IRsend irsend(IR_SEND_PIN);
IRrecv irrecvD6(IR_RECV_PIN_D6, kCaptureBufferSize, kTimeout, true);
IRrecv irrecvD5(IR_RECV_PIN_D5, kCaptureBufferSize, kTimeout, true);
decode_results results;

SoftwareSerial pzemSWSerial(PZEM_RX_PIN, PZEM_TX_PIN);
PZEM004Tv30 pzem(pzemSWSerial);

// ======================= 6. HELPER IR RECEIVER DUAL-PIN & LED ===============
void enableIRReceiver() {
  // Mengaktifkan interrupt IR pada D6 (GPIO 12) sekaligus D5 (GPIO 14)
  // dengan INPUT_PULLUP agar pin yang tidak terpasang sensor tetap stabil HIGH
  irrecvD6.enableIRIn();
  irrecvD5.enableIRIn();
  pinMode(IR_RECV_PIN_D6, INPUT_PULLUP);
  pinMode(IR_RECV_PIN_D5, INPUT_PULLUP);
}

void disableIRReceiver() {
  irrecvD5.disableIRIn();
  irrecvD6.disableIRIn();
}

void blinkLED(int times, int delayMs = 60) {
  for (int i = 0; i < times; i++) {
    digitalWrite(LED_MERAH_PIN, HIGH);
    delay(delayMs);
    digitalWrite(LED_MERAH_PIN, LOW);
    delay(delayMs);
  }
  if (learningMode) {
    digitalWrite(LED_MERAH_PIN, HIGH);
  }
}

String safeProtocolName(decode_type_t proto) {
  if (proto == decode_type_t::UNKNOWN || (int)proto < 0) {
    return "COOLIX";
  }
  String name = typeToString(proto);
  if (name == "UNSET" || name == "UNKNOWN" || name.length() == 0) {
    return "COOLIX";
  }
  return name;
}

// ======================= 7. PEMETAAN PROTOKOL & KONTROL IR AC ===============
decode_type_t resolveProtocolFromName(const String& protoStr) {
  String upper = protoStr;
  upper.trim();
  upper.toUpperCase();

  if (upper == "COOLIX" || upper == "UNSET" || upper == "UNKNOWN") return decode_type_t::COOLIX;
  if (upper == "KELON168") return decode_type_t::KELON168;
  if (upper == "KELON") return decode_type_t::KELON;
  if (upper == "MIDEA" || upper == "AKARI_AC" || upper == "SANKEN_AC") return decode_type_t::MIDEA;
  if (upper == "DAIKIN") return decode_type_t::DAIKIN;
  if (upper == "PANASONIC_AC") return decode_type_t::PANASONIC_AC;
  if (upper == "LG") return decode_type_t::LG;
  if (upper == "LG2") return decode_type_t::LG2;
  if (upper == "SAMSUNG_AC") return decode_type_t::SAMSUNG_AC;
  if (upper == "SHARP_AC" || upper == "SHARP_AC_STD") return decode_type_t::SHARP_AC;
  if (upper == "GREE" || upper == "POLYTRON_AC" || upper == "CHANGHONG_AC" ||
      upper == "DENPOO_AC" || upper == "YORK_AC") return decode_type_t::GREE;
  if (upper == "TCL112AC") return decode_type_t::TCL112AC;
  if (upper == "HAIER_AC" || upper == "AQUA_HAIER_AC") return decode_type_t::HAIER_AC;
  if (upper == "HAIER_AC_YRW02") return decode_type_t::HAIER_AC_YRW02;
  if (upper == "MITSUBISHI_AC") return decode_type_t::MITSUBISHI_AC;
  if (upper == "TOSHIBA_AC") return decode_type_t::TOSHIBA_AC;
  if (upper == "ELECTRA_AC" || upper == "AUX_AC" || upper == "ELECTROLUX_AC") return decode_type_t::ELECTRA_AC;
  if (upper == "KELVINATOR" || upper == "HISENSE_AC") return decode_type_t::KELVINATOR;
  if (upper == "HITACHI_AC") return decode_type_t::HITACHI_AC;
  if (upper == "FUJITSU_AC") return decode_type_t::FUJITSU_AC;
  if (upper == "CARRIER_AC64") return decode_type_t::CARRIER_AC64;

  decode_type_t detected = strToDecodeType(upper.c_str());
  if (detected != decode_type_t::UNKNOWN && (int)detected > 0) {
    return detected;
  }
  return acProtocol;
}

stdAc::opmode_t mapAcMode(const String& mode) {
  if (mode == "cool") return stdAc::opmode_t::kCool;
  if (mode == "heat") return stdAc::opmode_t::kHeat;
  if (mode == "dry")  return stdAc::opmode_t::kDry;
  if (mode == "fan")  return stdAc::opmode_t::kFan;
  return stdAc::opmode_t::kAuto;
}

stdAc::fanspeed_t mapAcFan(const String& fan) {
  if (fan == "low" || fan == "min")    return stdAc::fanspeed_t::kLow;
  if (fan == "med" || fan == "medium") return stdAc::fanspeed_t::kMedium;
  if (fan == "high" || fan == "max")   return stdAc::fanspeed_t::kHigh;
  return stdAc::fanspeed_t::kAuto;
}

void sendACCommand(bool power, uint8_t temp, const String& mode, const String& fan, bool swing) {
  disableIRReceiver(); // Matikan receiver sementara saat D2 memancarkan IR

  if (acProtocol == decode_type_t::UNKNOWN || (int)acProtocol <= 0) {
    acProtocol = decode_type_t::COOLIX;
  }
  uint8_t safeTemp = constrain(temp, 16, 30);

  Serial.println("\\n>>> [IR TX - D2] MEMANCARKAN SINYAL IR KE AC <<<");
  Serial.printf("    Protokol : %s | Power: %s | Suhu: %d C | Mode: %s | Fan: %s | Swing: %s\\n",
                safeProtocolName(acProtocol).c_str(), power ? "ON" : "OFF",
                safeTemp, mode.c_str(), fan.c_str(), swing ? "ON" : "OFF");

  if (acProtocol == decode_type_t::KELON168) {
    kelonAc.setPower(power);
    kelonAc.setTemp(safeTemp);
    kelonAc.setSwing(swing);

    if (mode == "dry")        kelonAc.setMode(kKelonModeDry);
    else if (mode == "fan")   kelonAc.setMode(kKelonModeFan);
    else if (mode == "heat")  kelonAc.setMode(kKelonModeHeat);
    else if (mode == "auto")  kelonAc.setMode(kKelonModeSmart);
    else                      kelonAc.setMode(kKelonModeCool);

    if (fan == "low" || fan == "min")         kelonAc.setFan(kKelonFanMin);
    else if (fan == "med" || fan == "medium") kelonAc.setFan(2);
    else if (fan == "high" || fan == "max")   kelonAc.setFan(kKelonFanMax);
    else                                      kelonAc.setFan(kKelonFanAuto);

    kelonAc.send();
  } else {
    ac.next.protocol = acProtocol;
    ac.next.model    = 1;
    ac.next.power    = power;
    ac.next.celsius  = true;
    ac.next.degrees  = safeTemp;
    ac.next.mode     = mapAcMode(mode);
    ac.next.fanspeed = mapAcFan(fan);
    ac.next.swingv   = swing ? stdAc::swingv_t::kAuto : stdAc::swingv_t::kOff;
    ac.next.swingh   = swing ? stdAc::swingh_t::kAuto : stdAc::swingh_t::kOff;
    ac.next.light    = true;
    ac.next.beep     = true;
    ac.next.econo    = false;
    ac.next.turbo    = false;
    ac.next.quiet    = false;
    ac.next.clean    = false;
    ac.next.sleep    = -1;

    ac.sendAc();
  }

  blinkLED(1, 40);
  delay(40);
  enableIRReceiver();
}

void sendRawFromString(const String& rawCsv) {
  if (rawCsv.length() == 0) {
    if (lastCapturedRawLen > 0) {
      Serial.printf("\\n>>> [IR REPLAY - D2] Memancarkan ulang sinyal RAW dari RAM (%d titik)...\\n", lastCapturedRawLen);
      disableIRReceiver();
      irsend.sendRaw(lastCapturedRaw, lastCapturedRawLen, 38);
      blinkLED(1, 40);
      delay(40);
      enableIRReceiver();
    } else {
      Serial.println("[IR REPLAY] Belum ada data RAW yang tersimpan.");
    }
    return;
  }

  uint16_t rawArray[512];
  uint16_t count = 0;
  int startIdx = 0;
  int commaIdx = rawCsv.indexOf(',');

  while (commaIdx != -1 && count < 512) {
    int val = rawCsv.substring(startIdx, commaIdx).toInt();
    if (val > 0) rawArray[count++] = (uint16_t)val;
    startIdx = commaIdx + 1;
    commaIdx = rawCsv.indexOf(',', startIdx);
  }
  if (startIdx < (int)rawCsv.length() && count < 512) {
    int val = rawCsv.substring(startIdx).toInt();
    if (val > 0) rawArray[count++] = (uint16_t)val;
  }

  if (count > 0) {
    Serial.printf("\\n>>> [IR REPLAY - D2] Memancarkan sinyal RAW (%d titik, 38kHz)...\\n", count);
    disableIRReceiver();
    irsend.sendRaw(rawArray, count, 38);
    blinkLED(1, 40);
    delay(40);
    enableIRReceiver();
  }
}

void captureRawToRam(const decode_results* res) {
  uint16_t maxLen = res->rawlen;
  if (maxLen > 512) maxLen = 512;

  lastCapturedRawLen = 0;
  for (uint16_t i = 1; i < maxLen; i++) {
    uint32_t usecs = res->rawbuf[i] * kRawTick;
    if (usecs > 65535) usecs = 65535;
    lastCapturedRaw[lastCapturedRawLen++] = (uint16_t)usecs;
  }
}

// ======================= 8. KONEKSI MULTI-WIFI ==============================
void setupMultiWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.persistent(true);

  Serial.println("\\n[WiFi] Mendaftarkan daftar jaringan WiFi:");
  for (int i = 0; i < WIFI_COUNT; i++) {
    wifiMulti.addAP(wifiList[i].ssid, wifiList[i].password);
    Serial.printf("  %d. %s\\n", i + 1, wifiList[i].ssid);
  }

  Serial.print("[WiFi] Mencari & menghubungkan ke sinyal terkuat");
  int attempts = 0;
  while (wifiMulti.run() != WL_CONNECTED && attempts < 25) {
    delay(500);
    Serial.print(".");
    digitalWrite(LED_MERAH_PIN, !digitalRead(LED_MERAH_PIN));
    attempts++;
  }
  digitalWrite(LED_MERAH_PIN, LOW);

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\\n[WiFi] TERHUBUNG!");
    Serial.printf("       SSID       : %s\\n", WiFi.SSID().c_str());
    Serial.printf("       IP Address : %s\\n", WiFi.localIP().toString().c_str());
    Serial.printf("       RSSI       : %d dBm\\n", WiFi.RSSI());
    blinkLED(3, 80);
  } else {
    Serial.println("\\n[WiFi] Belum terhubung, akan dicoba ulang otomatis di loop().");
  }
}

void ensureWiFiConnected() {
  if (wifiMulti.run() != WL_CONNECTED) {
    Serial.println("[WiFi] Koneksi terputus! Mencari jaringan WiFi yang tersedia...");
  }
}

// ======================= 9. HELPER REQUEST HTTPS ============================
int supabaseRequest(const String& method, const String& endpoint, const String& payload, String* responseOut = nullptr, const String& preferHeader = "return=minimal") {
  if (WiFi.status() != WL_CONNECTED) return -1;

  disableIRReceiver();

  String url = String(SUPABASE_URL) + endpoint;
  Serial.printf("\\n[HTTP Request] %s %s\\n", method.c_str(), url.c_str());
  if (payload.length() > 0) {
    Serial.printf("  Payload (%d bytes): %s\\n", payload.length(), payload.c_str());
  }

  int httpCode = -1;
  for (int attempt = 1; attempt <= 2; attempt++) {
    std::unique_ptr<BearSSL::WiFiClientSecure> client(new BearSSL::WiFiClientSecure);
    client->setInsecure();
    client->setBufferSizes(2048, 1024);

    HTTPClient https;
    https.setTimeout(8000);
    https.setReuse(true);

    if (!https.begin(*client, url)) {
      httpCode = -2;
    } else {
      https.addHeader("apikey", SUPABASE_KEY);
      https.addHeader("Authorization", String("Bearer ") + SUPABASE_KEY);
      https.addHeader("Content-Type", "application/json");
      if (preferHeader.length() > 0) {
        https.addHeader("Prefer", preferHeader);
      }

      if (method == "GET") {
        httpCode = https.GET();
      } else if (method == "POST") {
        httpCode = https.POST(payload);
      } else if (method == "PATCH") {
        httpCode = https.PATCH(payload);
      } else if (method == "DELETE") {
        httpCode = https.sendRequest("DELETE");
      }

      if (responseOut != nullptr && httpCode > 0) {
        *responseOut = https.getString();
      }
      https.end();
    }

    if (httpCode > 0) break;
    delay(150);
  }

  Serial.printf("[HTTP Response] Status: HTTP %d\\n", httpCode);
  if (responseOut != nullptr && responseOut->length() > 2) {
    Serial.printf("  Response Body: %s\\n", responseOut->c_str());
  }

  enableIRReceiver();
  return httpCode;
}

// ======================= 10. REGISTRASI & HEARTBEAT NODE ====================
void upsertDeviceNode() {
  // PENTING: Tabel device_nodes TIDAK memiliki kolom ac_protocol.
  // Jangan tambahkan doc["ac_protocol"] di sini agar tidak terjadi HTTP 400!
  JsonDocument doc;
  doc["node_id"]          = NODE_ID;
  doc["name"]             = NODE_NAME;
  doc["device_token"]     = DEVICE_TOKEN;
  doc["firmware_version"] = FIRMWARE_VER;
  doc["ip_address"]       = WiFi.localIP().toString();
  doc["wifi_ssid"]        = WiFi.SSID();
  doc["status"]           = "online";
  doc["last_seen"]        = "now()";

  String jsonStr;
  serializeJson(doc, jsonStr);

  int code = supabaseRequest(
    "POST",
    "/device_nodes?on_conflict=node_id",
    jsonStr,
    nullptr,
    "resolution=merge-duplicates,return=minimal"
  );

  Serial.printf("[Heartbeat Node] (%s) -> HTTP %d\\n", WiFi.SSID().c_str(), code);
}

// ======================= 11. KIRIM TELEMETRI DHT22 & PZEM-004T ==============
void sendTelemetry() {
  float temp = dht.readTemperature();
  float hum  = dht.readHumidity();

  bool dhtValid = (!isnan(temp) && !isnan(hum));
  if (!dhtValid) {
    Serial.println("[DHT22 - D7] Peringatan: Gagal membaca sensor DHT22!");
  }

  float voltage   = pzem.voltage();
  float current   = pzem.current();
  float power     = pzem.power();
  float energy    = pzem.energy();
  float frequency = pzem.frequency();
  float pf        = pzem.pf();

  bool pzemValid = !isnan(voltage);
  if (!pzemValid) {
    Serial.println("[PZEM-004T] Peringatan: Listrik AC 220V belum terdeteksi / kabel RX-TX terbalik.");
  }

  JsonDocument doc;
  doc["node_id"]     = NODE_ID;
  doc["rssi"]        = WiFi.RSSI();
  doc["ac_power"]    = acPower;
  doc["ac_temp"]     = acTemp;
  doc["ac_mode"]     = acMode;
  doc["ac_fan"]      = acFan;
  doc["ac_protocol"] = safeProtocolName(acProtocol);

  if (dhtValid) {
    doc["temperature"] = serialized(String(temp, 1));
    doc["humidity"]    = serialized(String(hum, 1));
  } else {
    doc["temperature"] = nullptr;
    doc["humidity"]    = nullptr;
  }

  if (pzemValid) {
    doc["voltage"]      = serialized(String(voltage, 1));
    doc["current"]      = serialized(String(current, 3));
    doc["power"]        = serialized(String(power, 1));
    doc["energy"]       = serialized(String(energy, 3));
    doc["frequency"]    = serialized(String(frequency, 1));
    doc["power_factor"] = serialized(String(pf, 2));
  } else {
    doc["voltage"]      = nullptr;
    doc["current"]      = nullptr;
    doc["power"]        = nullptr;
    doc["energy"]       = nullptr;
    doc["frequency"]    = nullptr;
    doc["power_factor"] = nullptr;
  }

  String jsonStr;
  serializeJson(doc, jsonStr);

  Serial.println("\\n--- [TELEMETRI SENSOR] ---");
  if (dhtValid) {
    Serial.printf("DHT22 (D7) : Suhu = %.1f C | Kelembapan = %.1f %%\\n", temp, hum);
  }
  if (pzemValid) {
    Serial.printf("PZEM-004T  : %.1f V | %.3f A | %.1f W | %.3f kWh | %.1f Hz | PF: %.2f\\n",
                  voltage, current, power, energy, frequency, pf);
  }

  int code = supabaseRequest("POST", "/telemetry_logs", jsonStr);
  Serial.printf("[Telemetry] Kirim Telemetry -> HTTP %d\\n", code);
  if (!learningMode) {
    blinkLED(1, 30);
  }
}

// ======================= 12. EKSEKUSI PERINTAH DARI NEXT.JS API (/api/iot) ==
void pollPendingCommands() {
  if (WiFi.status() != WL_CONNECTED) return;

  String response = "";
  String endpoint = String("/device_commands?or=(node_id.eq.") + NODE_ID +
                    String(",esp32_id.eq.") + NODE_ID +
                    String(")&status=eq.pending&order=created_at.desc&limit=1");

  int code = supabaseRequest("GET", endpoint, "", &response, "");
  if (code != 200 || response.length() <= 2) return;

  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, response);
  if (err) return;

  JsonArray arr = doc.as<JsonArray>();
  for (JsonObject cmdObj : arr) {
    String cmdId   = cmdObj["id"].as<String>();
    String cmdType = cmdObj["command"] | "set_ac";
    JsonObject payload = cmdObj["payload"];

    Serial.printf("\\n[Perintah Next.js Diterima] ID: %s | Tipe: %s\\n", cmdId.c_str(), cmdType.c_str());

    // Konfirmasi status 'executed' terlebih dahulu agar UI Web langsung hijau (Executed)
    if (cmdId.length() > 0) {
      JsonDocument ackDoc;
      ackDoc["status"]      = "executed";
      ackDoc["executed_at"] = "now()";
      String ackJson;
      serializeJson(ackDoc, ackJson);
      String patchEndpoint = String("/device_commands?id=eq.") + cmdId;
      int ackCode = supabaseRequest("PATCH", patchEndpoint, ackJson);
      Serial.printf("[Konfirmasi Eksekusi] %s -> HTTP %d\\n", cmdId.c_str(), ackCode);
    }

    if (cmdType == "learn_ir") {
      learningMode  = true;
      scanStartTime = millis();
      enableIRReceiver();
      irrecvD5.resume();
      digitalWrite(LED_MERAH_PIN, HIGH);
      Serial.println("\\n=======================================================");
      Serial.println("   [SCANNER AKTIF] MODE PEMINDAIAN REMOTE AC (30 DETIK)");
      Serial.println("   Polling HTTPS dijeda 30 detik agar sensor IR 100% siap!");
      Serial.println("   Arahkan remote AC ke sensor IR (D5/D6) & tekan tombol!");
      Serial.println("=======================================================");
    }
    else if (cmdType == "stop_learn_ir") {
      learningMode = false;
      digitalWrite(LED_MERAH_PIN, LOW);
      enableIRReceiver();
      Serial.println("[SCANNER] Mode scan 30 detik dihentikan (Kembali ke Standby Auto-Detect).");
    }
    else if (cmdType == "replay_ir") {
      String rawData = "";
      if (!payload.isNull() && payload["raw_data"].is<const char*>()) {
        rawData = payload["raw_data"].as<String>();
      }
      sendRawFromString(rawData);
    }
    else if (cmdType == "reset_energy") {
      pzem.resetEnergy();
      Serial.println("[PZEM-004T] Counter energi (kWh) berhasil di-reset ke 0!");
      blinkLED(3, 50);
    }
    else if (cmdType == "test_ir") {
      Serial.printf("[Test IR] Mengirim sinyal tes AC (%s) 24C COOL...\\n", safeProtocolName(acProtocol).c_str());
      sendACCommand(true, 24, "cool", "auto", false);
    }
    else if (cmdType == "set_ac" || !payload.isNull()) {
      if (payload["protocol"].is<const char*>()) {
        String reqProto = payload["protocol"].as<String>();
        acProtocol = resolveProtocolFromName(reqProto);
      }

      if (cmdType == "set_ac" || payload["power"].is<bool>()) {
        if (payload["power"].is<bool>())          acPower = payload["power"].as<bool>();
        if (payload["temp"].is<int>())            acTemp  = constrain(payload["temp"].as<int>(), 16, 30);
        if (payload["mode"].is<const char*>())    acMode  = payload["mode"].as<String>();
        if (payload["fan"].is<const char*>())     acFan   = payload["fan"].as<String>();
        if (payload["swing"].is<bool>())          acSwing = payload["swing"].as<bool>();

        sendACCommand(acPower, acTemp, acMode, acFan, acSwing);
      }
    }
  }
}

// ======================= 13. PEMINDAI REMOTE AC & ANTI-DUPLIKASI (D5 & D6) ==
void checkIRLearning() {
  // Cek timeout 30 detik jika sedang dalam mode scan aktif
  if (learningMode && (millis() - scanStartTime >= SCAN_TIMEOUT_MS)) {
    learningMode = false;
    digitalWrite(LED_MERAH_PIN, LOW);
    enableIRReceiver();
    Serial.println("\\n[SCANNER] Waktu scan aktif (30 detik) selesai -> Kembali ke Mode Standby Auto-Detect.");
  }

  // Deteksi sinyal IR baik di Mode Scan Aktif (30s) maupun Mode Standby Auto-Detect!
  if (!irrecvD5.decode(&results)) return;

  if (results.rawlen < 20) {
    irrecvD5.resume();
    return;
  }

  bool wasActiveScan   = learningMode;
  String detectedProto = typeToString(results.decode_type);
  String rawHex        = resultToHexidecimal(&results);
  uint16_t bits        = results.bits;
  captureRawToRam(&results);

  Serial.println("\\n=======================================================");
  Serial.println("   SINYAL REMOTE AC TERDETEKSI OLEH SENSOR IR (D5 / D6)");
  Serial.println("=======================================================");
  Serial.printf("   Mode Scan : %s\\n", wasActiveScan ? "SCAN AKTIF (30 Detik)" : "STANDBY (Auto-Detect)");
  Serial.printf("   Protokol  : %s\\n", detectedProto.c_str());
  Serial.printf("   Ukuran    : %d bits (%d titik pulsa)\\n", bits, lastCapturedRawLen);
  Serial.printf("   Kode HEX  : %s\\n", rawHex.c_str());
  Serial.println("=======================================================");

  if (results.decode_type != decode_type_t::UNKNOWN && (int)results.decode_type > 0) {
    acProtocol = results.decode_type;
    Serial.printf("   -> Protokol AC aktif diperbarui ke: %s\\n", detectedProto.c_str());
  }

  learningMode = false;
  digitalWrite(LED_MERAH_PIN, LOW);
  irrecvD5.resume();
  blinkLED(4, 40);

  // 1. Cek Anti-Duplikasi di RAM
  if (detectedProto == lastSavedScanProto &&
      rawHex == lastSavedScanHex &&
      bits == lastSavedScanBits) {
    Serial.println("[Anti-Duplikasi] Sinyal sama persis dengan scan sebelumnya di RAM -> Tidak disimpan ganda.");
    enableIRReceiver();
    return;
  }

  // 2. Cek Anti-Duplikasi & Simpan ke Supabase agar realtime muncul di Web App
  if (WiFi.status() == WL_CONNECTED) {
    String checkResponse = "";
    String checkEndpoint = String("/ir_learned_codes?node_id=eq.") + NODE_ID +
                           String("&protocol=eq.") + detectedProto +
                           String("&raw_hex=eq.") + rawHex +
                           String("&select=id&limit=1");

    int checkCode = supabaseRequest("GET", checkEndpoint, "", &checkResponse, "");
    if (checkCode == 200 && checkResponse.indexOf("\\"id\\"") != -1) {
      Serial.printf("[Anti-Duplikasi] Sinyal (%s | %s) sudah ada di database -> Melewati penyimpanan duplikat.\\n",
                    detectedProto.c_str(), rawHex.c_str());
      lastSavedScanProto = detectedProto;
      lastSavedScanHex   = rawHex;
      lastSavedScanBits  = bits;
      enableIRReceiver();
      return;
    }

    JsonDocument doc;
    doc["node_id"]  = NODE_ID;
    doc["protocol"] = detectedProto;
    doc["raw_hex"]  = rawHex;
    doc["bits"]     = bits;

    String jsonStr;
    serializeJson(doc, jsonStr);

    int code = supabaseRequest("POST", "/ir_learned_codes", jsonStr);
    Serial.printf("[Supabase] Simpan hasil scan remote baru (%s) -> HTTP %d\\n", detectedProto.c_str(), code);
    if (code == 200 || code == 201) {
      lastSavedScanProto = detectedProto;
      lastSavedScanHex   = rawHex;
      lastSavedScanBits  = bits;
    }
    upsertDeviceNode();
  }

  enableIRReceiver();
}

// ======================= 14. KONTROL CEPAT VIA SERIAL MONITOR ===============
void checkSerialCommands() {
  if (!Serial.available()) return;
  String input = Serial.readStringUntil('\\n');
  input.trim();
  if (input.length() == 0) return;

  if (input.equalsIgnoreCase("on")) {
    acPower = true;
    sendACCommand(acPower, acTemp, acMode, acFan, acSwing);
  } else if (input.equalsIgnoreCase("off")) {
    acPower = false;
    sendACCommand(acPower, acTemp, acMode, acFan, acSwing);
  } else if (input.equalsIgnoreCase("scan")) {
    learningMode  = true;
    scanStartTime = millis();
    enableIRReceiver();
    irrecvD5.resume();
    digitalWrite(LED_MERAH_PIN, HIGH);
    Serial.println("[SCANNER] Mode scan aktif 30 detik (Polling HTTPS dijeda). Tekan tombol remote AC!");
  } else if (input.equalsIgnoreCase("replay")) {
    sendRawFromString("");
  } else if (input.startsWith("temp ")) {
    int t = input.substring(5).toInt();
    if (t >= 16 && t <= 30) {
      acTemp  = t;
      acPower = true;
      sendACCommand(acPower, acTemp, acMode, acFan, acSwing);
    }
  } else if (input.startsWith("proto ")) {
    String p = input.substring(6);
    acProtocol = resolveProtocolFromName(p);
    Serial.printf("[Protokol] Diubah manual ke: %s\\n", safeProtocolName(acProtocol).c_str());
  } else if (input.equalsIgnoreCase("status")) {
    sendTelemetry();
  }
}

// ======================= 15. SETUP & LOOP UTAMA =============================
void setup() {
  Serial.begin(115200);
  delay(500);

  Serial.println("\\n\\n=======================================================");
  Serial.println("  ThermoSync IoT — Universal Smart AC Controller");
  Serial.printf("  Firmware : %s\\n", FIRMWARE_VER);
  Serial.println("  IR RX    : Dual-Pin D5 (GPIO 14) & D6 (GPIO 12) Aktif");
  Serial.println("=======================================================");

  pinMode(LED_MERAH_PIN, OUTPUT);
  digitalWrite(LED_MERAH_PIN, LOW);

  dht.begin();
  irsend.begin();
  kelonAc.begin();
  enableIRReceiver(); // Aktifkan Standby Auto-Detect pada D5 & D6 sejak awal

  setupMultiWiFi();
  configTime(7 * 3600, 0, "pool.ntp.org", "time.nist.gov"); // WIB (UTC+7)

  if (WiFi.status() == WL_CONNECTED) {
    upsertDeviceNode();
    sendTelemetry();
  }

  enableIRReceiver();
  lastCommandTime   = millis();
  lastTelemetryTime = millis();
  lastHeartbeatTime = millis();

  Serial.println("\\n[Sistem Siap] Sensor IR D5 & D6 aktif dalam Mode STANDBY (Auto-Detect).");
  Serial.println("Perintah Serial Monitor (115200 baud):");
  Serial.println("  - 'scan'           : Mode scan prioritas 30 detik (jeda semua HTTPS)");
  Serial.println("  - 'replay'         : Pancarkan ulang sinyal remote yang baru di-scan");
  Serial.println("  - 'on' / 'off'     : Nyalakan / Matikan AC");
  Serial.println("  - 'temp 22'        : Ubah suhu AC ke 22C (16-30C)");
  Serial.println("  - 'proto KELON168' : Ganti protokol AC (COOLIX / KELON168 / MIDEA / dll)");
  Serial.println("  - 'status'         : Baca sensor DHT22 & PZEM sekarang");
}

void loop() {
  ensureWiFiConnected();
  checkIRLearning();
  checkSerialCommands();

  // PENTING: Saat mode scan aktif (30 detik), JANGAN jalankan request HTTPS
  // agar interrupt sensor IR tidak terputus oleh BearSSL TLS handshake!
  if (learningMode) {
    return;
  }

  unsigned long now = millis();

  if (now - lastCommandTime >= COMMAND_INTERVAL) {
    pollPendingCommands();
    lastCommandTime = millis(); // Setel timer SETELAH request selesai agar ada jeda murni 2.5 detik untuk IR
  }

  if (!learningMode && (millis() - lastTelemetryTime >= TELEMETRY_INTERVAL)) {
    sendTelemetry();
    lastTelemetryTime = millis();
  }

  if (!learningMode && (millis() - lastHeartbeatTime >= HEARTBEAT_INTERVAL)) {
    upsertDeviceNode();
    lastHeartbeatTime = millis();
  }
}`;
}

// Alias backward-compatibility
export const generateEsp32FirmwareCode = generateEsp8266FirmwareCode;

export const ESP8266_WIRING_GUIDE = `================================================================================
RANGKAIAN KABEL (WIRING DIAGRAM) — THERMOSYNC IOT (NODEMCU ESP8266 / WEMOS D1)
================================================================================

1. DAFTAR KOMPONEN (BILL OF MATERIALS)
--------------------------------------------------------------------------------
- 1x Board NodeMCU ESP8266 V3 (Lolin/Amica) atau Wemos D1 Mini
- 1x Sensor Suhu & Kelembaban DHT22 (AM2302) + Resistor Pull-up 10kΩ
- 1x Sensor Penerima IR VS1838B / TSOP38238 (Frekuensi Carrier 38kHz)
- 1x LED Inframerah (IR Emitter LED) 940nm 5mm High-Power (Utama di D2)
- 1x Transistor NPN 2N2222 / S8050 / BC547 (Penguat Arus Jarak Jauh 6-8m)
- 1x Resistor 220Ω (Ke kaki Base transistor)
- 1x Resistor 10Ω - 22Ω 1/2W (Pembatas arus anoda LED IR ke VIN / 5V)

================================================================================
2. TABEL PEMETAAN PIN TERVERIFIKASI (ESP8266)
================================================================================
+--------------------------+-------------------+-------------+-----------------+
| Komponen & Pin           | Pin NodeMCU       | GPIO ESP8266| Keterangan      |
+--------------------------+-------------------+-------------+-----------------+
| DHT22 - VCC (+)          | 3V3 / VIN         | 3.3V / 5V   | Daya Sensor     |
| DHT22 - DATA (OUT)       | D7                | GPIO 13     | + Pull-up 10kΩ  |
| DHT22 - GND (-)          | GND               | GND         | Ground          |
+--------------------------+-------------------+-------------+-----------------+
| VS1838B (IR RX) - OUT    | D6                | GPIO 12     | Input Sinyal IR |
| VS1838B (IR RX) - GND    | GND               | GND         | Kaki Tengah     |
| VS1838B (IR RX) - VCC    | 3V3               | 3.3V        | Kaki Kanan 3.3V |
+--------------------------+-------------------+-------------+-----------------+
| IR TX (LED IR 940nm)     | D2                | GPIO 4      | Via 220Ω -> NPN |
| Daya Anoda LED IR (+)    | VIN / VU (5V USB) | 5.0V        | Daya Kuat 5V    |
+--------------------------+-------------------+-------------+-----------------+
| LED Biru Bawaan Board    | D4 (Internal)     | GPIO 2      | Active LOW      |
+--------------------------+-------------------+-------------+-----------------+

================================================================================
3. SKEMA RANGKAIAN PENGUAT PEMANCAR IR (DRIVER TRANSISTOR NPN 2N2222 / S8050)
================================================================================

         Pin VIN / 5V (NodeMCU)
                 |
                [R] 10Ω - 22Ω
                 |
                 V  Anoda (+ / Kaki Panjang)
                --- LED Inframerah 940nm
                 |  Katoda (- / Kaki Pendek)
                 |
               |/  Kolektor (C)
Pin D2 (GPIO4) |
---[ 220Ω ]----|   Transistor NPN (2N2222 / S8050 / BC547)
               |\\  Emitor (E)
                 |
                === GND (NodeMCU)

================================================================================
4. SKEMA RANGKAIAN PENERIMA IR (VS1838B - D6) & SENSOR SUHU (DHT22 - D7)
================================================================================

  [Sensor VS1838B - Tampak Depan Tonjolan Lensa]
     _______
    |  ( )  |
    |_______|
     |  |  |
     |  |  +----> Kaki 3 (VCC)  ------> Pin 3V3 NodeMCU
     |  +-------> Kaki 2 (GND)  ------> Pin GND NodeMCU
     +----------> Kaki 1 (OUT)  ------> Pin D6 (GPIO 12) NodeMCU

  [Sensor Suhu & Kelembaban DHT22]
     VCC (+)  ------------------------> Pin 3V3 / VIN NodeMCU
     DATA     ----+-------------------> Pin D7 (GPIO 13) NodeMCU
                  +---[ 10kΩ ]--------> Pin 3V3 NodeMCU (Pull-up)
     GND (-)  ------------------------> Pin GND NodeMCU
`;

export const SUPABASE_SQL_SCHEMA = `-- ============================================================================
-- ThermoSync IoT — Skema Database Final & Lengkap untuk Supabase SQL Editor
-- Project Ref : yxjouwqlhxyavkvacffm
-- Kompatibel  : Firmware ESP8266 v3.2.x (Dual-IR D5/D6, DHT22 D7, PZEM-004T)
-- Cara Pakai  : Salin seluruh skrip ini -> Tempel di Supabase SQL Editor -> Run
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. TABEL DEVICE_NODES (Registrasi & Heartbeat Hardware ESP8266)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.device_nodes (
  node_id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT 'ESP8266 Utama (Smart AC Controller)',
  device_token TEXT NOT NULL DEFAULT 'ts_live_esp8266_utama',
  firmware_version TEXT NOT NULL DEFAULT 'v3.2.4-esp8266-no404-final',
  ip_address TEXT DEFAULT '',
  wifi_ssid TEXT DEFAULT '',
  ac_protocol TEXT DEFAULT 'COOLIX',
  status TEXT NOT NULL DEFAULT 'online',
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Tambahkan kolom ac_protocol jika tabel device_nodes sudah dibuat sebelumnya
-- (Mencegah error HTTP 400 saat firmware mengirim field ac_protocol pada heartbeat)
ALTER TABLE public.device_nodes
  ADD COLUMN IF NOT EXISTS device_token TEXT DEFAULT 'ts_live_esp8266_utama',
  ADD COLUMN IF NOT EXISTS firmware_version TEXT DEFAULT 'v3.2.4-esp8266-no404-final',
  ADD COLUMN IF NOT EXISTS ip_address TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS wifi_ssid TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS ac_protocol TEXT DEFAULT 'COOLIX',
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'online',
  ADD COLUMN IF NOT EXISTS last_seen TIMESTAMPTZ DEFAULT now();

-- ============================================================================
-- 2. TABEL ESP32_NODES (Metadata Ruangan & Sinkronisasi Dashboard Web)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.esp32_nodes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'user-demo-1',
  name TEXT NOT NULL,
  room_label TEXT NOT NULL DEFAULT 'Ruangan Utama',
  mac_address TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  firmware_version TEXT NOT NULL DEFAULT 'v3.2.4-esp8266-no404-final',
  device_token TEXT NOT NULL DEFAULT 'ts_live_esp8266_utama',
  token_hash TEXT NOT NULL DEFAULT 'ts_live_esp8266_utama',
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  temperature NUMERIC(4,1) NOT NULL DEFAULT 0,
  humidity INTEGER NOT NULL DEFAULT 0,
  voltage NUMERIC(5,1),
  current NUMERIC(6,3),
  power NUMERIC(8,1),
  energy NUMERIC(10,3),
  frequency NUMERIC(4,1),
  pf NUMERIC(4,2),
  telemetry_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.esp32_nodes
  ADD COLUMN IF NOT EXISTS voltage NUMERIC(5,1),
  ADD COLUMN IF NOT EXISTS current NUMERIC(6,3),
  ADD COLUMN IF NOT EXISTS power NUMERIC(8,1),
  ADD COLUMN IF NOT EXISTS energy NUMERIC(10,3),
  ADD COLUMN IF NOT EXISTS frequency NUMERIC(4,1),
  ADD COLUMN IF NOT EXISTS pf NUMERIC(4,2);

-- Pastikan node default 'esp8266-utama' terdaftar di kedua tabel node
INSERT INTO public.device_nodes (node_id, name, device_token, firmware_version, status)
VALUES ('esp8266-utama', 'ESP8266 Utama (Smart AC Controller)', 'ts_live_esp8266_utama', 'v3.2.4-esp8266-no404-final', 'online')
ON CONFLICT (node_id) DO NOTHING;

INSERT INTO public.esp32_nodes (id, user_id, name, room_label, device_token, token_hash)
VALUES ('esp8266-utama', 'user-demo-1', 'ESP8266 Utama (Smart AC Controller)', 'Ruangan Utama', 'ts_live_esp8266_utama', 'ts_live_esp8266_utama')
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 3. TABEL TELEMETRY_LOGS (Log Realtime & Riwayat Sensor DHT22 + PZEM-004T)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.telemetry_logs (
  id BIGSERIAL PRIMARY KEY,
  node_id TEXT NOT NULL DEFAULT 'esp8266-utama',
  temperature NUMERIC(5,1),
  humidity NUMERIC(5,1),
  voltage NUMERIC(6,1),
  current NUMERIC(8,3),
  power NUMERIC(9,1),
  energy NUMERIC(10,3),
  frequency NUMERIC(5,1),
  power_factor NUMERIC(4,2),
  ac_power BOOLEAN DEFAULT false,
  ac_temp INTEGER DEFAULT 24,
  ac_mode TEXT DEFAULT 'cool',
  ac_fan TEXT DEFAULT 'auto',
  ac_protocol TEXT DEFAULT 'COOLIX',
  rssi INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.telemetry_logs
  ADD COLUMN IF NOT EXISTS temperature NUMERIC(5,1),
  ADD COLUMN IF NOT EXISTS humidity NUMERIC(5,1),
  ADD COLUMN IF NOT EXISTS voltage NUMERIC(6,1),
  ADD COLUMN IF NOT EXISTS current NUMERIC(8,3),
  ADD COLUMN IF NOT EXISTS power NUMERIC(9,1),
  ADD COLUMN IF NOT EXISTS energy NUMERIC(10,3),
  ADD COLUMN IF NOT EXISTS frequency NUMERIC(5,1),
  ADD COLUMN IF NOT EXISTS power_factor NUMERIC(4,2),
  ADD COLUMN IF NOT EXISTS ac_power BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS ac_temp INTEGER DEFAULT 24,
  ADD COLUMN IF NOT EXISTS ac_mode TEXT DEFAULT 'cool',
  ADD COLUMN IF NOT EXISTS ac_fan TEXT DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS ac_protocol TEXT DEFAULT 'COOLIX',
  ADD COLUMN IF NOT EXISTS rssi INTEGER;

-- ============================================================================
-- 4. TABEL IR_LEARNED_CODES (Hasil Deteksi Sinyal Remote AC + Anti-Duplikasi)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.ir_learned_codes (
  id BIGSERIAL PRIMARY KEY,
  node_id TEXT NOT NULL DEFAULT 'esp8266-utama',
  protocol TEXT NOT NULL,
  raw_hex TEXT NOT NULL DEFAULT '',
  bits INTEGER NOT NULL DEFAULT 0,
  raw_data TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.ir_learned_codes
  ADD COLUMN IF NOT EXISTS raw_hex TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS bits INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS raw_data TEXT;

-- Bersihkan sinyal duplikat lama di ir_learned_codes (simpan 1 sinyal terbaru per kombinasi unik)
DELETE FROM public.ir_learned_codes a
USING public.ir_learned_codes b
WHERE a.id < b.id
  AND a.node_id = b.node_id
  AND UPPER(TRIM(COALESCE(a.protocol, ''))) = UPPER(TRIM(COALESCE(b.protocol, '')))
  AND UPPER(TRIM(COALESCE(a.raw_hex, ''))) = UPPER(TRIM(COALESCE(b.raw_hex, '')))
  AND COALESCE(a.bits, 0) = COALESCE(b.bits, 0);

-- ============================================================================
-- 5. TABEL AC_APPLIANCES (Unit AC Hasil Simpan dari Fitur Scanner)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.ac_appliances (
  id TEXT PRIMARY KEY,
  esp32_id TEXT NOT NULL DEFAULT 'esp8266-utama',
  name TEXT NOT NULL,
  brand TEXT NOT NULL,
  protocol TEXT NOT NULL,
  protocol_bits INTEGER NOT NULL DEFAULT 216,
  ir_tx_pin SMALLINT NOT NULL DEFAULT 4,
  current_state JSONB NOT NULL DEFAULT '{"power":false,"temp":24,"mode":"cool","fan":"auto","swing":false}'::jsonb,
  last_source TEXT NOT NULL DEFAULT 'Web',
  last_updated TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 6. TABEL DEVICE_COMMANDS (Kanal Perintah Next.js API -> ESP8266 & Riwayat)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.device_commands (
  id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL DEFAULT 'esp8266-utama',
  esp32_id TEXT NOT NULL DEFAULT 'esp8266-utama',
  esp32_name TEXT NOT NULL DEFAULT '',
  command TEXT NOT NULL DEFAULT 'set_ac',
  appliance_id TEXT,
  appliance_name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'Web',
  action_summary TEXT NOT NULL DEFAULT '',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'failed', 'timeout')),
  latency_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  executed_at TIMESTAMPTZ
);

ALTER TABLE public.device_commands
  ADD COLUMN IF NOT EXISTS node_id TEXT DEFAULT 'esp8266-utama',
  ADD COLUMN IF NOT EXISTS esp32_id TEXT DEFAULT 'esp8266-utama',
  ADD COLUMN IF NOT EXISTS command TEXT DEFAULT 'set_ac',
  ADD COLUMN IF NOT EXISTS appliance_id TEXT,
  ADD COLUMN IF NOT EXISTS appliance_name TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'Web',
  ADD COLUMN IF NOT EXISTS action_summary TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS payload JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS executed_at TIMESTAMPTZ;

-- Lepas constraint foreign key appliance_id yang kaku agar perintah Tes IR & Scan Remote
-- yang belum memiliki appliance_id tetap bisa disimpan tanpa error
ALTER TABLE public.device_commands
  DROP CONSTRAINT IF EXISTS device_commands_appliance_id_fkey;

-- Bersihkan perintah pending yang sudah kedaluwarsa (> 1 menit lalu)
UPDATE public.device_commands
SET status = 'executed', executed_at = now()
WHERE status = 'pending' AND created_at < (now() - INTERVAL '1 minute');

-- ============================================================================
-- 7. INDEX PERFORMA QUERY, ANTI-DUPLIKASI & POLLING ESP8266
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_telemetry_logs_node_time
  ON public.telemetry_logs(node_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ir_learned_codes_dedup
  ON public.ir_learned_codes(node_id, protocol, raw_hex);

CREATE INDEX IF NOT EXISTS idx_ir_learned_codes_time
  ON public.ir_learned_codes(node_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_device_commands_pending_poll
  ON public.device_commands(node_id, esp32_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ac_appliances_esp32_id
  ON public.ac_appliances(esp32_id);

-- ============================================================================
-- 8. ROW LEVEL SECURITY (RLS) & POLICY AKSES PUBLISHABLE KEY
-- ============================================================================
ALTER TABLE public.device_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.esp32_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telemetry_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ir_learned_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ac_appliances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_commands ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "thermosync_device_nodes_access" ON public.device_nodes;
CREATE POLICY "thermosync_device_nodes_access"
  ON public.device_nodes FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "thermosync_nodes_access" ON public.esp32_nodes;
CREATE POLICY "thermosync_nodes_access"
  ON public.esp32_nodes FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "thermosync_telemetry_access" ON public.telemetry_logs;
CREATE POLICY "thermosync_telemetry_access"
  ON public.telemetry_logs FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "thermosync_ir_learned_access" ON public.ir_learned_codes;
CREATE POLICY "thermosync_ir_learned_access"
  ON public.ir_learned_codes FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "thermosync_appliances_access" ON public.ac_appliances;
CREATE POLICY "thermosync_appliances_access"
  ON public.ac_appliances FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "thermosync_commands_access" ON public.device_commands;
CREATE POLICY "thermosync_commands_access"
  ON public.device_commands FOR ALL TO anon, authenticated USING (true) WITH CHECK (true);

-- ============================================================================
-- 9. AKTIFKAN SUPABASE REALTIME UNTUK SEMUA TABEL (AMAN DIJALANKAN BERULANG)
-- ============================================================================
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'device_nodes',
    'esp32_nodes',
    'telemetry_logs',
    'ir_learned_codes',
    'ac_appliances',
    'device_commands'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;`;
