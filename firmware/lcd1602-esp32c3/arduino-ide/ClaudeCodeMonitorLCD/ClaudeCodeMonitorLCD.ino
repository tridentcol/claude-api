// Claude Code Terminal Monitor — LCD 16x2 variant
// ESP32 DevKit (classic 30-pin) + LCD 16x2 I2C backpack + active buzzer.
//
// Mirrors http://localhost:3000/terminal on a physical LCD: polls the
// local Claude Code hooks bridge (src/app/api/hook/route.ts in the
// claude-api repo) directly over your LAN. No sessionKey, no Org ID, no
// Vercel involved at all — just your Mac's local IP.
//
// Requires, on the Mac running Claude Code:
//   1. `npm run dev` running (the claude-api Next.js app)
//   2. The Claude Code hooks registered in ~/.claude/settings.json
//      (statusLine + SessionStart/SessionEnd/UserPromptSubmit/PreToolUse/
//      PostToolUse/PostToolUseFailure/PreCompact/PostCompact/
//      PermissionRequest/Notification/Stop, all posting to
//      http://localhost:3000/api/hook) — see /terminal on the web app for
//      the setup note.
//
// Setup portal asks for WiFi + one field: "Bridge URL" — your Mac's local
// IP and port, e.g. http://172.17.0.172:3000. Find yours on macOS with:
//   ipconfig getifaddr en0
//
// Row 0: current project (or model, if no project yet) + connectivity dot
//        (* = last poll OK, x = failed).
// Row 1: depends on state — the tool currently running, "LISTO" + context
//        %, the permission/question message, "COMPACTANDO...", or
//        "SESION TERMINADA". Three distinct buzzer rhythms (see "Sound
//        design" below): a soft chirp entering "working", a short-short-
//        long chime entering "ready", and 4 quick pulses entering
//        "question" — repeated every 20s while still waiting, so it's
//        hard to miss even away from the desk.
//
// Robustness notes (this is meant to run unattended for weeks):
//   - A dropped WiFi connection retries quietly via WiFi.reconnect() for
//     30s before falling back to the captive setup portal — a router
//     reboot or brief interference no longer strands the device in
//     "SETUP MODE" waiting for someone to reconfigure it by hand.
//   - All live state (status/project/model/tool/message) lives in
//     fixed-size char buffers, not Arduino String objects, so repeated
//     updates every 2s can't fragment the heap over days of uptime.
//   - Set VERBOSE_SERIAL to 0 below for quiet long-term operation (still
//     prints WiFi/setup events, just not the per-poll HTTP log line).
//
// Wiring: LCD SDA->GPIO21, SCL->GPIO22, VCC->5V, GND->GND.
//         Buzzer +->GPIO13, -->GND.

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <LiquidCrystal_I2C.h>
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiManager.h>
#include <Wire.h>

#define LCD_SDA 21
#define LCD_SCL 22
#define BUZZER_PIN 13

// Set to 0 to silence the per-poll "GET ... -> codigo HTTP: ..." line for
// quiet long-term operation. WiFi/setup events still print either way.
#define VERBOSE_SERIAL 1

// Local network, cheap to poll -- much faster than the claude.ai variant's
// 30s interval, so the display feels close to real-time.
static const unsigned long POLL_INTERVAL_MS = 2000;
static const unsigned long QUESTION_REMINDER_MS = 20000;
// How long to retry WiFi.reconnect() quietly before giving up and
// re-opening the captive setup portal.
static const unsigned long WIFI_RECONNECT_GRACE_MS = 30000;
static const char *SETUP_AP_NAME = "ClaudeCodeMonitor-Setup";

LiquidCrystal_I2C *lcd = nullptr;
Preferences prefs;

char bridgeUrl[128] = "";

// Fixed-size buffers, not String -- this state gets overwritten every
// poll, forever, and Arduino String reallocation on a long-running ESP32
// eventually fragments the heap. See "Robustness notes" above.
char status[16] = "working";
char lastStatusBuf[16] = "";
char project[64] = "";
char model[32] = "";
char currentTool[32] = "";
char message[128] = "";
int contextPct = -1;
bool lastPollOk = false;

// While status stays "question", nudge again periodically instead of
// beeping once and going silent -- a single beep is easy to miss if
// you're away from the desk.
static unsigned long lastQuestionReminder = 0;

// ---------- Sound design ----------
// This is a 2-pin ACTIVE buzzer: it only takes on/off, there's no pitch or
// tone control (no tone()/ledcWriteTone() will change how it sounds -- it
// has its own fixed-frequency internal oscillator). So "good sound design"
// here means distinct, recognizable RHYTHMS -- pulse count, length, and
// spacing -- the same trick game consoles used for beeper-only sound
// effects before they had real audio chips.

void beepRaw(unsigned int ms) {
  digitalWrite(BUZZER_PIN, HIGH);
  delay(ms);
  digitalWrite(BUZZER_PIN, LOW);
}

// "Se puso a trabajar" -- un solo chirp corto y discreto. Pasa seguido
// (cada prompt nuevo), asi que se mantiene casi imperceptible: una
// confirmacion, no una alarma.
void soundWorking() {
  beepRaw(35);
}

// "Listo" -- corto-corto-largo. Un mini "listo!" hecho solo con ritmo,
// sin necesitar tono: dos toques rapidos que anuncian, y uno largo que
// cierra, como un acorde de resolucion.
void soundReady() {
  beepRaw(70);
  delay(55);
  beepRaw(70);
  delay(55);
  beepRaw(240);
}

// "Te necesita" -- 4 pulsos cortos y parejos, deliberadamente mas rapido
// y repetitivo que "listo", para que se distinga sin mirar la pantalla:
// se siente urgente por el ritmo, no por el tono.
void soundQuestion() {
  for (int i = 0; i < 4; i++) {
    beepRaw(55);
    delay(65);
  }
}

// Most "1602 I2C" backpacks ack at 0x27 (PCF8574) or 0x3F (PCF8574A).
uint8_t detectLcdAddress() {
  const uint8_t candidates[] = {0x27, 0x3F, 0x20, 0x38};
  for (uint8_t addr : candidates) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) return addr;
  }
  return 0x27;
}

void showLines(const char *line1, const char *line2) {
  lcd->clear();
  lcd->setCursor(0, 0);
  lcd->print(line1);
  lcd->setCursor(0, 1);
  lcd->print(line2);
}

void runSetupPortal() {
  showLines("SETUP MODE", SETUP_AP_NAME);

  WiFiManagerParameter bridgeParam(
      "bridge", "Bridge URL (tu Mac, ej http://172.17.0.172:3000)",
      bridgeUrl, sizeof(bridgeUrl) - 1);

  WiFiManager wm;
  wm.addParameter(&bridgeParam);
  wm.setConfigPortalTimeout(300);

  bool connected = wm.autoConnect(SETUP_AP_NAME);
  if (!connected) {
    showLines("Setup timed out", "retrying...");
    delay(2000);
    return;
  }

  strncpy(bridgeUrl, bridgeParam.getValue(), sizeof(bridgeUrl) - 1);
  prefs.putString("bridge", bridgeUrl);

  showLines("WiFi OK", WiFi.localIP().toString().c_str());
  Serial.println("=== WiFi conectado ===");
  Serial.print("SSID: ");
  Serial.println(WiFi.SSID());
  Serial.print("IP del ESP32: ");
  Serial.println(WiFi.localIP().toString());
  Serial.print("Gateway: ");
  Serial.println(WiFi.gatewayIP().toString());
  Serial.print("Bridge URL configurado: ");
  Serial.println(bridgeUrl);
  Serial.println("======================");
  delay(800);
}

// Transient WiFi drops (router reboot, brief interference) should NOT
// strand the device in the 5-minute captive setup portal -- that requires
// a human to walk over and reconfigure it. Retry quietly for
// WIFI_RECONNECT_GRACE_MS first; only fall back to the portal if the
// network is genuinely gone (e.g. the password actually changed).
void ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) return;

  static unsigned long disconnectedSince = 0;
  static bool wasConnected = true;

  if (wasConnected) {
    disconnectedSince = millis();
    wasConnected = false;
    lastPollOk = false;
    Serial.println("WiFi perdido -- reintentando en silencio...");
  }

  WiFi.reconnect();
  delay(500);

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("WiFi reconectado.");
    wasConnected = true;
    return;
  }

  if (millis() - disconnectedSince > WIFI_RECONNECT_GRACE_MS) {
    Serial.println("WiFi no volvio tras 30s -- abriendo portal de setup.");
    runSetupPortal();
    wasConnected = true; // restart the grace timer after the portal attempt
  }
}

void poll() {
  if (WiFi.status() != WL_CONNECTED || strlen(bridgeUrl) == 0) return;

  char url[160];
  snprintf(url, sizeof(url), "%s/api/hook", bridgeUrl);

#if VERBOSE_SERIAL
  Serial.print("GET ");
  Serial.print(url);
  Serial.print(" -> ");
#endif

  HTTPClient http;
  if (!http.begin(url)) {
    lastPollOk = false;
#if VERBOSE_SERIAL
    Serial.println("http.begin() fallo (URL invalida?)");
#endif
    return;
  }
  http.setTimeout(3000);

  int code = http.GET();
#if VERBOSE_SERIAL
  Serial.print("codigo HTTP: ");
  Serial.println(code);
#endif
  if (code <= 0) {
    Serial.print("  error de conexion: ");
    Serial.println(http.errorToString(code));
  }
  if (code != 200) {
    lastPollOk = false;
    http.end();
    return;
  }

  // getString() (not getStream()) -- the local dev server replies with
  // Transfer-Encoding: chunked, and ArduinoJson can choke on the raw
  // chunked stream from getStream(). getString() properly de-chunks it
  // first, so we hand ArduinoJson a clean buffer instead.
  String payload = http.getString();
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, payload);
  http.end();
  if (err) {
    Serial.print("error parseando JSON: ");
    Serial.println(err.c_str());
    lastPollOk = false;
    return;
  }

  lastPollOk = true;
  strlcpy(status, doc["status"] | "working", sizeof(status));
  strlcpy(project, doc["project"] | "", sizeof(project));
  strlcpy(model, doc["model"] | "", sizeof(model));
  strlcpy(currentTool, doc["currentTool"] | "", sizeof(currentTool));
  strlcpy(message, doc["message"] | "", sizeof(message));
  contextPct = doc["contextUsedPercent"] | -1;

  if (strcmp(status, lastStatusBuf) != 0) {
    if (strcmp(status, "working") == 0) {
      soundWorking();
    } else if (strcmp(status, "ready") == 0) {
      soundReady();
    } else if (strcmp(status, "question") == 0) {
      soundQuestion();
      lastQuestionReminder = millis();
    }
    strlcpy(lastStatusBuf, status, sizeof(lastStatusBuf));
  } else if (strcmp(status, "question") == 0 &&
             millis() - lastQuestionReminder >= QUESTION_REMINDER_MS) {
    soundQuestion();
    lastQuestionReminder = millis();
  }
}

void draw() {
  char dot = lastPollOk ? '*' : 'x';

  const char *label = strlen(project) > 0 ? project : (strlen(model) > 0 ? model : "claude code");
  char row0[17];
  snprintf(row0, sizeof(row0), "%-15.15s%c", label, dot);

  char row1[17];
  if (strcmp(status, "question") == 0) {
    snprintf(row1, sizeof(row1), "%-16.16s", message);
  } else if (strcmp(status, "compacting") == 0) {
    snprintf(row1, sizeof(row1), "%-16.16s", "COMPACTANDO...");
  } else if (strcmp(status, "ended") == 0) {
    snprintf(row1, sizeof(row1), "%-16.16s", "SESION TERMINADA");
  } else if (strcmp(status, "ready") == 0) {
    if (contextPct >= 0) {
      snprintf(row1, sizeof(row1), "%-12.12s%3d%%", "LISTO", contextPct);
    } else {
      snprintf(row1, sizeof(row1), "%-16.16s", "LISTO");
    }
  } else { // working
    const char *toolLabel = strlen(currentTool) > 0 ? currentTool : "TRABAJANDO";
    if (contextPct >= 0) {
      snprintf(row1, sizeof(row1), "%-12.12s%3d%%", toolLabel, contextPct);
    } else {
      snprintf(row1, sizeof(row1), "%-16.16s", toolLabel);
    }
  }

  showLines(row0, row1);
}

void setup() {
  Serial.begin(115200);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  Wire.begin(LCD_SDA, LCD_SCL);
  uint8_t addr = detectLcdAddress();
  lcd = new LiquidCrystal_I2C(addr, 16, 2);
  lcd->init();
  lcd->backlight();

  prefs.begin("claude-code-mon", false);
  String saved = prefs.getString("bridge", "");
  saved.toCharArray(bridgeUrl, sizeof(bridgeUrl));

  while (WiFi.status() != WL_CONNECTED || strlen(bridgeUrl) == 0) {
    runSetupPortal();
  }

  showLines("CLAUDE CODE", "conectando...");
  delay(500);
  poll();
  draw();
}

void loop() {
  static unsigned long lastPoll = 0;
  unsigned long now = millis();

  ensureWifi();

  if (now - lastPoll >= POLL_INTERVAL_MS) {
    lastPoll = now;
    poll();
    draw();
  }

  delay(50);
}
