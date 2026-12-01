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

  return `/**
 * ============================================================================
 * ThermoSync IoT — Universal Smart AC Controller Firmware (ESP8266 + Supabase)
 * ============================================================================
 * Target Board : NodeMCU ESP8266 V3 (ESP-12E) / Wemos D1 Mini
 * Unit AC      : Multi-Protokol (COOLIX, KELON168, MIDEA, DAIKIN, dll.)
 * Node ID      : ${safeNodeId}
 *
 * Pinout Hardware Terverifikasi (ESP8266):
 *   - DHT22 Sensor Suhu       -> D7 (GPIO 13)
 *   - IR Receiver (VS1838B)   -> D6 (GPIO 12)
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
#include <time.h>

// ======================= 1. DEFINISI PIN ESP8266 ============================
#define DHTPIN          13   // D7 = GPIO 13 (Sensor Suhu & Kelembapan DHT22)
#define DHTTYPE         DHT22
#define IR_RECV_PIN     12   // D6 = GPIO 12 (IR Receiver VS1838B)
#define IR_SEND_PIN     4    // D2 = GPIO 4  (IR Transmitter LED IR)
#define PZEM_RX_PIN     5    // D1 = GPIO 5  (Hubungkan ke TX PZEM-004T)
#define PZEM_TX_PIN     2    // D4 = GPIO 2  (Hubungkan ke RX PZEM-004T)
#define LED_MERAH_PIN   0    // D3 = GPIO 0  (LED Indikator Merah Eksternal)

// ======================= 2. KREDENSIAL SUPABASE =============================
const char* SUPABASE_URL  = "https://yxjouwqlhxyavkvacffm.supabase.co/rest/v1";
const char* SUPABASE_KEY  = "sb_publishable_5Seo0EalLnpxVHfGbpS_pQ_w5bS7AJj";

const char* NODE_ID       = "${safeNodeId}";
const char* NODE_NAME     = "${safeNodeName}";
const char* DEVICE_TOKEN  = "${safeToken}";
const char* FIRMWARE_VER  = "v3.1.3-esp8266-scanner";

// ======================= 3. KONFIGURASI SEMUA WIFI ==========================
struct WiFiNetwork {
  const char* ssid;
  const char* password;
};

WiFiNetwork wifiList[] = {
  {"HOTSPOT_POLBENG", ""},
  {"Selese",          "Selesebersama1998"},
  {"Selese_1",        "Selesebersama1998"},
  {"Selese_3",        "Seleseselese"}
};
const int WIFI_COUNT = sizeof(wifiList) / sizeof(wifiList[0]);

// ======================= 4. KONFIGURASI AC & INTERVAL =======================
decode_type_t acProtocol = decode_type_t::COOLIX;
const uint16_t kCaptureBufferSize = 1024;
const uint8_t  kTimeout = 50;

const unsigned long TELEMETRY_INTERVAL = 30000; // Kirim data sensor tiap 30 detik
const unsigned long COMMAND_INTERVAL   = 3000;  // Cek perintah dashboard tiap 3 detik
const unsigned long HEARTBEAT_INTERVAL = 60000; // Update status online node tiap 60 detik
const unsigned long SCAN_TIMEOUT_MS    = 30000; // Batas waktu mode scan remote 30 detik

unsigned long lastTelemetryTime = 0;
unsigned long lastCommandTime   = 0;
unsigned long lastHeartbeatTime = 0;
unsigned long scanStartTime     = 0;

// State Lokal AC
bool    acPower      = false;
uint8_t acTemp       = 24;
String  acMode       = "cool";
String  acFan        = "auto";
bool    acSwing      = false;
bool    learningMode = false;

// Penyimpanan sinyal RAW terakhir di RAM untuk fitur Replay langsung
uint16_t lastCapturedRaw[512];
uint16_t lastCapturedRawLen = 0;

// ======================= 5. INISIALISASI OBJEK ==============================
ESP8266WiFiMulti wifiMulti;
DHT dht(DHTPIN, DHTTYPE);
IRac ac(IR_SEND_PIN);
IRsend irsend(IR_SEND_PIN);
IRrecv irrecv(IR_RECV_PIN, kCaptureBufferSize, kTimeout, true);
decode_results results;

SoftwareSerial pzemSWSerial(PZEM_RX_PIN, PZEM_TX_PIN);
PZEM004Tv30 pzem(pzemSWSerial);

// ======================= 6. FUNGSI INDIKATOR LED ============================
void blinkLED(int times, int delayMs = 80) {
  for (int i = 0; i < times; i++) {
    digitalWrite(LED_MERAH_PIN, HIGH);
    delay(delayMs);
    digitalWrite(LED_MERAH_PIN, LOW);
    delay(delayMs);
  }
}

// ======================= 7. PEMETAAN PROTOKOL & KONTROL IR AC ===============
decode_type_t resolveProtocolFromName(const String& protoStr) {
  String upper = protoStr;
  upper.trim();
  upper.toUpperCase();

  if (upper == "COOLIX") return decode_type_t::COOLIX;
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
  if (detected != decode_type_t::UNKNOWN) {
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
  if (fan == "low" || fan == "min")  return stdAc::fanspeed_t::kLow;
  if (fan == "med" || fan == "medium") return stdAc::fanspeed_t::kMedium;
  if (fan == "high" || fan == "max") return stdAc::fanspeed_t::kHigh;
  return stdAc::fanspeed_t::kAuto;
}

void sendACCommand(bool power, uint8_t temp, const String& mode, const String& fan, bool swing) {
  irrecv.disableIRIn(); // Matikan receiver D6 sementara saat D2 memancarkan IR

  ac.next.protocol = acProtocol;
  ac.next.model    = 1;
  ac.next.power    = power;
  ac.next.celsius  = true;
  ac.next.degrees  = constrain(temp, 16, 30);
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

  Serial.println("\\n>>> [IR TX - D2] MEMANCARKAN SINYAL IR KE AC <<<");
  Serial.printf("    Protokol : %s\\n", typeToString(acProtocol).c_str());
  Serial.printf("    Power    : %s | Suhu: %d C | Mode: %s | Fan: %s | Swing: %s\\n",
                power ? "ON" : "OFF", ac.next.degrees, mode.c_str(), fan.c_str(),
                swing ? "ON" : "OFF");

  // Kirim 2x dengan jeda 120ms agar sensor AC menerima sinyal dengan pasti
  ac.sendAc();
  delay(120);
  ac.sendAc();

  blinkLED(2, 60);
  delay(80);
  irrecv.enableIRIn(); // Aktifkan kembali receiver D6
}

// Fungsi memancarkan ulang (Replay) sinyal RAW hasil scan remote
void sendRawFromString(const String& rawCsv) {
  if (rawCsv.length() == 0) {
    if (lastCapturedRawLen > 0) {
      Serial.printf("\\n>>> [IR REPLAY - D2] Memancarkan ulang sinyal RAW dari RAM (%d titik)...\\n", lastCapturedRawLen);
      irrecv.disableIRIn();
      irsend.sendRaw(lastCapturedRaw, lastCapturedRawLen, 38);
      delay(120);
      irsend.sendRaw(lastCapturedRaw, lastCapturedRawLen, 38);
      blinkLED(2, 60);
      delay(80);
      irrecv.enableIRIn();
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
    Serial.printf("\\n>>> [IR REPLAY - D2] Memancarkan sinyal RAW dari Supabase (%d titik, 38kHz)...\\n", count);
    irrecv.disableIRIn();
    irsend.sendRaw(rawArray, count, 38);
    delay(120);
    irsend.sendRaw(rawArray, count, 38);
    blinkLED(2, 60);
    delay(80);
    irrecv.enableIRIn();
  }
}

// Simpan titik pulsa RAW ke RAM untuk fitur Replay langsung tanpa membebani Heap/HTTPS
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
    blinkLED(3, 100);
  } else {
    Serial.println("\\n[WiFi] Belum terhubung, akan dicoba ulang otomatis di loop().");
  }
}

void ensureWiFiConnected() {
  if (wifiMulti.run() != WL_CONNECTED) {
    Serial.println("[WiFi] Koneksi terputus! Mencari jaringan WiFi yang tersedia...");
  }
}

// ======================= 9. HELPER REQUEST HTTPS SUPABASE ===================
int supabaseRequest(const String& method, const String& endpoint, const String& payload, String* responseOut = nullptr, const String& preferHeader = "return=minimal") {
  if (WiFi.status() != WL_CONNECTED) return -1;

  // Matikan sementara interrupt timer IR (50us) selama enkripsi TLS BearSSL agar tidak timeout (-11)
  irrecv.disableIRIn();

  int httpCode = -1;
  for (int attempt = 1; attempt <= 2; attempt++) {
    std::unique_ptr<BearSSL::WiFiClientSecure> client(new BearSSL::WiFiClientSecure);
    client->setInsecure();
    client->setBufferSizes(2048, 1024);

    HTTPClient https;
    https.setTimeout(10000);
    https.setReuse(false);

    String url = String(SUPABASE_URL) + endpoint;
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
      }

      if (responseOut != nullptr && httpCode > 0) {
        *responseOut = https.getString();
      }
      https.end();
    }

    if (httpCode > 0) break; // Berhasil dapat response HTTP
    delay(250);
  }

  irrecv.enableIRIn();
  return httpCode;
}

// ======================= 10. REGISTRASI & HEARTBEAT NODE ====================
void upsertDeviceNode() {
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

  Serial.printf("[Supabase] Heartbeat Node (%s) -> HTTP %d\\n", WiFi.SSID().c_str(), code);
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
  doc["ac_protocol"] = typeToString(acProtocol);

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
  Serial.printf("[Supabase] Kirim Telemetry -> HTTP %d\\n", code);
  if (!learningMode) {
    blinkLED(1, 40);
  }
}

// ======================= 12. POLLING PERINTAH DARI DASHBOARD ================
void pollPendingCommands() {
  String response;
  String endpoint = String("/device_commands?or=(node_id.eq.") + NODE_ID +
                    String(",esp32_id.eq.") + NODE_ID +
                    String(")&status=eq.pending&order=created_at.asc&limit=5");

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

    Serial.printf("\\n[Command] Menerima perintah ID: %s | Tipe: %s\\n", cmdId.c_str(), cmdType.c_str());

    if (cmdType == "learn_ir") {
      learningMode  = true;
      scanStartTime = millis();
      irrecv.resume();
      digitalWrite(LED_MERAH_PIN, HIGH); // LED Merah menyala selama mode scan aktif
      Serial.println("\\n=======================================================");
      Serial.println("   [SCANNER AKTIF] MODE PEMINDAIAN REMOTE AC (30 DETIK)");
      Serial.println("   Arahkan remote AC ke sensor IR D6 lalu tekan tombol!");
      Serial.println("=======================================================");
    }
    else if (cmdType == "stop_learn_ir") {
      learningMode = false;
      digitalWrite(LED_MERAH_PIN, LOW);
      Serial.println("[SCANNER] Mode pemindaian remote dihentikan.");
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
      blinkLED(3, 60);
    }
    else if (cmdType == "test_ir") {
      Serial.printf("[Test IR] Mengirim sinyal tes AC (%s) 24C COOL...\\n", typeToString(acProtocol).c_str());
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

    // Update status perintah menjadi 'executed' di Supabase
    JsonDocument ackDoc;
    ackDoc["status"]      = "executed";
    ackDoc["executed_at"] = "now()";
    String ackJson;
    serializeJson(ackDoc, ackJson);

    String patchEndpoint = String("/device_commands?id=eq.") + cmdId;
    int ackCode = supabaseRequest("PATCH", patchEndpoint, ackJson);
    Serial.printf("[Supabase] Konfirmasi Perintah (%s) -> HTTP %d\\n", cmdId.c_str(), ackCode);
  }
}

// ======================= 13. PEMINDAI REMOTE AC (IR RECEIVER D6) ============
void checkIRLearning() {
  // Matikan mode scan otomatis jika sudah lewat 30 detik tanpa sinyal
  if (learningMode && (millis() - scanStartTime >= SCAN_TIMEOUT_MS)) {
    learningMode = false;
    digitalWrite(LED_MERAH_PIN, LOW);
    Serial.println("\\n[SCANNER] Waktu scan remote (30 detik) habis.");
  }

  if (!irrecv.decode(&results)) return;

  // Abaikan noise pendek (< 8 titik pulsa)
  if (results.rawlen < 8) {
    irrecv.resume();
    return;
  }

  String detectedProto = typeToString(results.decode_type);
  String rawHex        = resultToHexidecimal(&results);
  uint16_t bits        = results.bits;
  captureRawToRam(&results);

  Serial.println("\\n=======================================================");
  Serial.println("   SINYAL REMOTE AC TERDETEKSI OLEH SENSOR D6 (GPIO 12)");
  Serial.println("=======================================================");
  Serial.printf("   Mode Scan : %s\\n", learningMode ? "AKTIF (Dari Dashboard)" : "STANDBY (Auto-Detect)");
  Serial.printf("   Protokol  : %s\\n", detectedProto.c_str());
  Serial.printf("   Ukuran    : %d bits (%d titik pulsa)\\n", bits, lastCapturedRawLen);
  Serial.printf("   Kode HEX  : %s\\n", rawHex.c_str());
  Serial.println("=======================================================");

  // Jika protokol dikenali oleh library IRremoteESP8266, otomatis jadikan protokol aktif
  if (results.decode_type != decode_type_t::UNKNOWN) {
    acProtocol = results.decode_type;
    Serial.printf("   -> Protokol AC aktif diperbarui ke: %s\\n", detectedProto.c_str());
  }

  // Selesaikan mode scan jika sedang aktif
  if (learningMode) {
    learningMode = false;
    digitalWrite(LED_MERAH_PIN, LOW);
  }
  blinkLED(4, 45);

  // Simpan hasil scan ke tabel ir_learned_codes (payload ringkas ~135 byte agar tidak HTTP -11)
  if (WiFi.status() == WL_CONNECTED) {
    JsonDocument doc;
    doc["node_id"]  = NODE_ID;
    doc["protocol"] = detectedProto;
    doc["raw_hex"]  = rawHex;
    doc["bits"]     = bits;

    String jsonStr;
    serializeJson(doc, jsonStr);

    int code = supabaseRequest("POST", "/ir_learned_codes", jsonStr);
    Serial.printf("[Supabase] Simpan hasil scan remote (%s) -> HTTP %d\\n", detectedProto.c_str(), code);
    upsertDeviceNode();
  }

  irrecv.resume();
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
    digitalWrite(LED_MERAH_PIN, HIGH);
    Serial.println("[SCANNER] Mode scan remote aktif selama 30 detik. Tekan tombol remote AC!");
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
    Serial.printf("[Protokol] Diubah manual ke: %s\\n", typeToString(acProtocol).c_str());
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
  Serial.println("  Firmware : v3.1.3-esp8266-scanner");
  Serial.println("=======================================================");

  pinMode(LED_MERAH_PIN, OUTPUT);
  digitalWrite(LED_MERAH_PIN, LOW);

  dht.begin();
  irsend.begin();
  irrecv.enableIRIn();

  setupMultiWiFi();
  configTime(7 * 3600, 0, "pool.ntp.org", "time.nist.gov"); // WIB (UTC+7)

  if (WiFi.status() == WL_CONNECTED) {
    upsertDeviceNode();
    sendTelemetry();
  }

  Serial.println("\\n[Sistem Siap] Perintah Serial Monitor (115200 baud):");
  Serial.println("  - 'scan'           : Aktifkan mode scan remote AC (30 detik)");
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

  unsigned long now = millis();

  if (now - lastCommandTime >= COMMAND_INTERVAL) {
    lastCommandTime = now;
    pollPendingCommands();
  }

  if (now - lastTelemetryTime >= TELEMETRY_INTERVAL) {
    lastTelemetryTime = now;
    sendTelemetry();
  }

  if (now - lastHeartbeatTime >= HEARTBEAT_INTERVAL) {
    lastHeartbeatTime = now;
    upsertDeviceNode();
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
-- ThermoSync IoT — Skema Database Lengkap untuk Supabase SQL Editor
-- Project Ref : yxjouwqlhxyavkvacffm
-- Kompatibel  : ESP8266 (DHT22 D7, IR RX D6, IR TX D2, LED D4) & 24 Merek AC
-- Cara Pakai  : Salin seluruh skrip ini -> Tempel di Supabase SQL Editor -> Run
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. TABEL UNIT HUB ESP8266, SENSOR DHT22 & MODUL LISTRIK PZEM-004T v4.0
CREATE TABLE IF NOT EXISTS public.esp32_nodes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'user-demo-1',
  name TEXT NOT NULL,
  room_label TEXT NOT NULL DEFAULT '',
  mac_address TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  firmware_version TEXT NOT NULL DEFAULT 'v2.7.0-esp8266-pzem',
  device_token TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  temperature NUMERIC(4,1) NOT NULL DEFAULT 25.0,
  humidity INTEGER NOT NULL DEFAULT 60,
  voltage NUMERIC(5,1),
  current NUMERIC(6,2),
  power NUMERIC(8,1),
  energy NUMERIC(10,3),
  frequency NUMERIC(4,1),
  pf NUMERIC(4,2),
  telemetry_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Tambah kolom PZEM-004T v4.0 jika tabel sudah dibuat sebelumnya
ALTER TABLE public.esp32_nodes
  ADD COLUMN IF NOT EXISTS voltage NUMERIC(5,1),
  ADD COLUMN IF NOT EXISTS current NUMERIC(6,2),
  ADD COLUMN IF NOT EXISTS power NUMERIC(8,1),
  ADD COLUMN IF NOT EXISTS energy NUMERIC(10,3),
  ADD COLUMN IF NOT EXISTS frequency NUMERIC(4,1),
  ADD COLUMN IF NOT EXISTS pf NUMERIC(4,2);

-- 2. TABEL UNIT AC TERDAFTAR (24 MEREK UNIVERSAL)
CREATE TABLE IF NOT EXISTS public.ac_appliances (
  id TEXT PRIMARY KEY,
  esp32_id TEXT NOT NULL REFERENCES public.esp32_nodes(id) ON DELETE CASCADE,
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

-- 3. TABEL ANTREAN PERINTAH & RIWAYAT KONTROL AC
CREATE TABLE IF NOT EXISTS public.device_commands (
  id TEXT PRIMARY KEY,
  esp32_id TEXT NOT NULL REFERENCES public.esp32_nodes(id) ON DELETE CASCADE,
  esp32_name TEXT NOT NULL DEFAULT '',
  appliance_id TEXT REFERENCES public.ac_appliances(id) ON DELETE CASCADE,
  appliance_name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'Web' CHECK (source IN ('Web', 'Remote Fisik', 'Scanner')),
  action_summary TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'failed', 'timeout')),
  latency_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  executed_at TIMESTAMPTZ
);

-- 4. TABEL TANGKAPAN SCANNER IR (VS1838B D6 / GPIO 12)
CREATE TABLE IF NOT EXISTS public.ir_scanner_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  esp32_id TEXT NOT NULL REFERENCES public.esp32_nodes(id) ON DELETE CASCADE,
  protocol TEXT NOT NULL,
  bits INTEGER NOT NULL DEFAULT 0,
  sample_hex TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. INDEX PERFORMA QUERY & POLLING ESP8266
CREATE INDEX IF NOT EXISTS idx_esp32_nodes_user_id ON public.esp32_nodes(user_id);
CREATE INDEX IF NOT EXISTS idx_esp32_nodes_token_hash ON public.esp32_nodes(token_hash);
CREATE INDEX IF NOT EXISTS idx_ac_appliances_esp32_id ON public.ac_appliances(esp32_id);
CREATE INDEX IF NOT EXISTS idx_device_commands_poll ON public.device_commands(esp32_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ir_scanner_events_node ON public.ir_scanner_events(esp32_id, created_at DESC);

-- 6. TRIGGER OTOMATIS UPDATED_AT
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_esp32_nodes_updated_at ON public.esp32_nodes;
CREATE TRIGGER trg_esp32_nodes_updated_at
  BEFORE UPDATE ON public.esp32_nodes
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 7. ROW LEVEL SECURITY (RLS) & POLICY AKSES PUBLISHABLE KEY
ALTER TABLE public.esp32_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ac_appliances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ir_scanner_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "thermosync_nodes_access" ON public.esp32_nodes;
CREATE POLICY "thermosync_nodes_access"
  ON public.esp32_nodes FOR ALL
  TO anon, authenticated
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "thermosync_appliances_access" ON public.ac_appliances;
CREATE POLICY "thermosync_appliances_access"
  ON public.ac_appliances FOR ALL
  TO anon, authenticated
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "thermosync_commands_access" ON public.device_commands;
CREATE POLICY "thermosync_commands_access"
  ON public.device_commands FOR ALL
  TO anon, authenticated
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "thermosync_scanner_access" ON public.ir_scanner_events;
CREATE POLICY "thermosync_scanner_access"
  ON public.ir_scanner_events FOR ALL
  TO anon, authenticated
  USING (true) WITH CHECK (true);

-- 8. AKTIFKAN SUPABASE REALTIME (AMAN DIJALANKAN BERULANG)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'esp32_nodes'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.esp32_nodes;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'ac_appliances'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ac_appliances;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'device_commands'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.device_commands;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND tablename = 'ir_scanner_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.ir_scanner_events;
  END IF;
END $$;`;
