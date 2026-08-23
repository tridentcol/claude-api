// Buzzy — LCD 16x2 variant
// ESP32 DevKit (classic 30-pin) + LCD 16x2 I2C backpack + active buzzer.
//
// Mirrors http://localhost:3000/terminal on a physical LCD: polls the
// local Claude Code hooks bridge (src/app/api/hook/route.ts, or the
// claude-code-monitor-plugin's standalone server) directly over your LAN.
// No sessionKey, no Org ID, no Vercel involved at all — just your Mac's
// local IP.
//
// Requires, on the Mac running Claude Code, ONE of:
//   - the claude-code-monitor Claude Code plugin (bridge on port 4317), or
//   - `npm run dev` in the claude-api repo (bridge on port 3000)
//
// ---------- WiFi setup: two paths ----------
//
// 1. Improv Wi-Fi (primary, browser-based, no phone needed): flash from
//    /flash in a browser that supports Web Serial (Chrome/Edge desktop).
//    Right after flashing, the SAME browser tab offers a WiFi network
//    picker over the USB cable — no separate access point, no phone. Once
//    connected, the device serves its own tiny setup page (this is what
//    the "visit device" link/button points you to) asking for exactly one
//    more thing: the Bridge URL. Submit it there, done, all in one tab.
//
// 2. Captive portal fallback (phone-based, unchanged from before): if the
//    device can't reach a computer running the Improv step within
//    IMPROV_WINDOW_MS of a fresh boot (e.g. moved somewhere without a
//    computer, or credentials were erased), it opens its own WiFi network
//    named Buzzy-Setup — connect from a phone, same as before.
//
// Once WiFi + Bridge URL are both saved, /setup no longer runs on its own
// (nothing left to configure on a normal boot). To go back in -- e.g. to
// change the Bridge URL -- hold the ESP32's BOOT button while it powers up
// or resets; it reconnects to saved WiFi as usual but also reopens /setup,
// showing its mDNS address (http://buzzy-xxxx.local/setup, unique per
// device via its MAC) on the LCD for a couple seconds -- no need to know
// its IP. Falls back to a raw IP visit only if mDNS doesn't resolve on the
// visitor's OS (Windows needs Bonjour installed; macOS/iOS/Linux work
// out of the box).
//
// Row 0: current project (or model, if no project yet) + connectivity dot
//        (* = last poll OK, x = failed).
// Row 1: depends on state — the tool currently running, "LISTO" + context
//        %, the permission/question message, "COMPACTANDO...", or
//        "SESION TERMINADA". Three distinct buzzer rhythms: a soft chirp
//        entering "working", a short-short-long chime entering "ready",
//        and 4 quick pulses entering "question" — repeated every 20s
//        while still waiting, so it's hard to miss even away from the
//        desk.
//
// Robustness notes (this is meant to run unattended for weeks):
//   - Saved WiFi credentials are tried directly on every boot after the
//     first — no USB or phone needed unless that fails.
//   - A dropped WiFi connection retries quietly via WiFi.reconnect() for
//     30s before falling back to the captive portal — a router reboot or
//     brief interference no longer strands the device in "SETUP MODE".
//   - All live state (status/project/model/tool/message) lives in
//     fixed-size char buffers, not Arduino String, so repeated updates
//     every 2s can't fragment the heap over days of uptime.
//   - Set VERBOSE_SERIAL to 0 below for quiet long-term operation (still
//     prints WiFi/setup events, just not the per-poll HTTP log line).
//
// Wiring: LCD SDA->GPIO21, SCL->GPIO22, VCC->5V, GND->GND.
//         Buzzer +->GPIO13, -->GND.
//
// Required libraries (Arduino IDE > Library Manager): "LiquidCrystal I2C",
// "ArduinoJson", "WiFiManager", "Improv WiFi Library". Board package:
// "esp32 by Espressif Systems", board "ESP32 Dev Module". (End users
// flashing from /flash need none of this — it's only for building from
// source.)

#include <ArduinoJson.h>
#include <ESPmDNS.h>
#include <HTTPClient.h>
#include <ImprovWiFiLibrary.h>
#include <LiquidCrystal_I2C.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>
#include <WiFiManager.h>
#include <Wire.h>

#define LCD_SDA 21
#define LCD_SCL 22
#define BUZZER_PIN 13
// Standard ESP32 DevKit BOOT button. Held during reset/power-up, it forces
// the onboard /setup page open even when WiFi + Bridge URL are already
// saved -- the only way back into that page once initial setup is done
// (see "Robustness notes" below).
#define BOOT_BUTTON_PIN 0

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
static const char *SETUP_AP_NAME = "Buzzy-Setup";
// First-time setup only: how long to wait for Improv (browser-over-USB)
// activity before falling back to the phone-based captive portal. Was
// 45s -- confirmed live that's not enough: the browser's own reset-retry
// loop (cycling through several reset waveforms, since this board's
// auto-reset circuit isn't reliably one-shot) plus normal human time
// filling in the WiFi form can both easily eat past 45s combined, at
// which point the device gives up on USB entirely and starts its own
// Buzzy-Setup AP mid-flow -- WiFiManager's blocking portal
// loop doesn't service Improv, so any WIFI_SETTINGS sent after that never
// arrives. 5 minutes matches CONFIG_SERVER_WINDOW_MS below.
static const unsigned long IMPROV_WINDOW_MS = 300000;
// How long the onboard /setup config page stays reachable waiting for the
// Bridge URL to be submitted, once WiFi connects via Improv.
static const unsigned long CONFIG_SERVER_WINDOW_MS = 300000;

LiquidCrystal_I2C *lcd = nullptr;
Preferences prefs;
ImprovWiFi improvSerial(&Serial);
WebServer configServer(80);

char bridgeUrl[128] = "";
char savedSsid[64] = "";
char savedPassword[64] = "";

// Row-1 labels for each status, customizable from the onboard /setup page
// (or from /flash's browser wizard, which POSTs the same fields to /save)
// instead of requiring a reflash to change what the LCD says. Sized to the
// display's own 16-char width + null terminator -- draw() truncates to that
// width anyway, so anything longer just gets cut the same way a hardcoded
// string would.
char workingLabel[17] = "TRABAJANDO";
char readyLabel[17] = "LISTO";
char compactingLabel[17] = "COMPACTANDO...";
char endedLabel[17] = "SESION TERMINADA";
// Shown for status=="question" when the bridge didn't pass a specific
// message (previously a hardcoded fallback baked into the bridge itself --
// src/app/api/hook/route.ts and the plugin's bridge-server.js -- moved here
// so there's one customizable place for it instead of two hardcoded ones).
char questionFallbackLabel[17] = "TE NECESITA";

// Re-labels the tool name reported by Claude Code's hooks (currentTool,
// straight from PreToolUse -- e.g. "Bash", "AskUserQuestion") to something
// shorter/friendlier, since those raw names show up as-is otherwise. Tools
// not in this set (resolveToolLabel() below) just show their raw name,
// same as before.
char toolBashLabel[17] = "BASH";
char toolReadLabel[17] = "LEYENDO";
char toolWriteLabel[17] = "ESCRIBIENDO";
char toolEditLabel[17] = "EDITANDO";
char toolAskLabel[17] = "PREGUNTA";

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

bool configServerRunning = false;
bool setupComplete = false;
bool forceSetup = false;

// While status stays "question", nudge again periodically instead of
// beeping once and going silent -- a single beep is easy to miss if
// you're away from the desk.
static unsigned long lastQuestionReminder = 0;

// ---------- Sound design ----------
// This is a 2-pin ACTIVE buzzer: it only takes on/off, there's no pitch or
// tone control. Distinct RHYTHMS instead of distinct tones.

void beepRaw(unsigned int ms) {
  digitalWrite(BUZZER_PIN, HIGH);
  delay(ms);
  digitalWrite(BUZZER_PIN, LOW);
}

void soundWorking() {
  beepRaw(35);
}

void soundReady() {
  beepRaw(70);
  delay(55);
  beepRaw(70);
  delay(55);
  beepRaw(240);
}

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

// ---------- mDNS (buzzy-xxxx.local) ----------
// Lets people get back into the device's /setup page later (change the
// Bridge URL, edit LCD labels) without knowing or looking up its IP.
// Suffixed with 2 bytes of the MAC so multiple devices on one LAN don't
// collide on the same hostname.

char mdnsHostname[20] = "";
bool mdnsStarted = false;

void computeMdnsHostname() {
  if (mdnsHostname[0] != '\0') return;
  String mac = WiFi.macAddress(); // e.g. "B0:CB:D8:C0:5E:C8"
  String suffix = mac.substring(12, 14) + mac.substring(15, 17); // "5EC8"
  suffix.toLowerCase();
  snprintf(mdnsHostname, sizeof(mdnsHostname), "buzzy-%s", suffix.c_str());
}

// Safe to call anytime (e.g. every loop() iteration) -- no-ops once started
// or while there's no WiFi connection yet. MDNS.begin() only works AFTER
// the WiFi stack is up; calling it earlier silently fails.
void ensureMDNS() {
  if (mdnsStarted || WiFi.status() != WL_CONNECTED) return;
  computeMdnsHostname();
  if (MDNS.begin(mdnsHostname)) {
    mdnsStarted = true;
    Serial.print("mDNS listo: http://");
    Serial.print(mdnsHostname);
    Serial.println(".local/setup");
  }
}

// "<hostname>.local" -- always exactly 16 characters (fits the LCD's width
// exactly: "buzzy-" (6) + 4 hex chars (4) + ".local" (6) = 16), so this
// doubles as the row-1 text for the "WiFi OK" screens instead of the raw
// (much less memorable) IP address.
const char *mdnsAddressLine() {
  static char buf[17];
  ensureMDNS();
  snprintf(buf, sizeof(buf), "%s.local", mdnsHostname);
  return buf;
}

// ---------- Onboard config webpage (Bridge URL) ----------
// Served once WiFi connects via Improv. This is what the Improv deviceUrl
// (http://{LOCAL_IPV4}/setup) points a visitor to -- lets you finish setup
// in the SAME browser tab used to flash, no phone required.

// One <input> row for the Bridge URL config form / the row-1 label fields
// below -- same markup shape, just a different name/value/placeholder/label.
String configField(const char *name, const char *label, const char *value, const char *placeholder,
                    int maxLength) {
  return "<label style='font-size:13px;color:#aaa'>" + String(label) + "</label><br>" +
         "<input name='" + String(name) + "' maxlength='" + String(maxLength) +
         "' style='width:100%;padding:10px;margin:8px 0;background:#111;color:#eee;"
         "border:1px solid #333;border-radius:6px' value='" +
         String(value) + "' placeholder='" + String(placeholder) + "'><br>";
}

void handleConfigRoot() {
  String html =
      "<!doctype html><html><head><meta name='viewport' "
      "content='width=device-width,initial-scale=1'>"
      "<title>Buzzy</title></head>"
      "<body style='font-family:-apple-system,sans-serif;background:#07090c;"
      "color:#eee;padding:2rem;max-width:420px;margin:0 auto'>"
      "<h2 style='color:#22d3ee'>Buzzy</h2>"
      "<p style='color:#999;font-size:14px'>WiFi conectado. Un ultimo dato:</p>"
      "<form method='POST' action='/save'>" +
      configField("bridge", "Bridge URL (IP local de tu Mac)", bridgeUrl, "http://192.168.1.50:4317", 127) +
      "<p style='color:#999;font-size:14px;margin-top:20px'>Mensajes de la pantalla "
      "(opcional, 16 caracteres):</p>" +
      configField("workLbl", "Trabajando (sin herramienta activa)", workingLabel, "TRABAJANDO", 16) +
      configField("readyLbl", "Listo", readyLabel, "LISTO", 16) +
      configField("compLbl", "Compactando", compactingLabel, "COMPACTANDO...", 16) +
      configField("endLbl", "Sesion terminada", endedLabel, "SESION TERMINADA", 16) +
      configField("qLbl", "Esperando respuesta (sin detalle)", questionFallbackLabel, "TE NECESITA", 16) +
      "<p style='color:#999;font-size:14px;margin-top:20px'>Nombres de herramientas "
      "(opcional, 16 caracteres):</p>" +
      configField("toolBash", "Bash", toolBashLabel, "BASH", 16) +
      configField("toolRead", "Read", toolReadLabel, "LEYENDO", 16) +
      configField("toolWrite", "Write", toolWriteLabel, "ESCRIBIENDO", 16) +
      configField("toolEdit", "Edit", toolEditLabel, "EDITANDO", 16) +
      configField("toolAsk", "AskUserQuestion", toolAskLabel, "PREGUNTA", 16) +
      "<button type='submit' style='padding:12px 24px;background:#22d3ee;"
      "color:#07090c;border:none;border-radius:8px;font-weight:600'>"
      "Guardar</button>"
      "</form></body></html>";
  configServer.send(200, "text/html", html);
}

// Shared by every label field below -- only overwrites when the form
// actually supplied a non-empty value, so a partial POST (e.g. just
// "bridge" from the flashing wizard's auto-configure step) never blanks
// out the others.
void saveLabelField(const char *argName, const char *prefsKey, char *buffer, size_t bufferSize) {
  if (configServer.hasArg(argName) && configServer.arg(argName).length() > 0) {
    strncpy(buffer, configServer.arg(argName).c_str(), bufferSize - 1);
    prefs.putString(prefsKey, buffer);
  }
}

// Saves whichever fields are present in the request -- both the Bridge-URL
// -only POST from the browser's flashing wizard and the full form from this
// device's own /setup page hit the same handler.
void handleConfigSave() {
  if (configServer.hasArg("bridge")) {
    strncpy(bridgeUrl, configServer.arg("bridge").c_str(), sizeof(bridgeUrl) - 1);
    prefs.putString("bridge", bridgeUrl);
  }
  saveLabelField("workLbl", "workLbl", workingLabel, sizeof(workingLabel));
  saveLabelField("readyLbl", "readyLbl", readyLabel, sizeof(readyLabel));
  saveLabelField("compLbl", "compLbl", compactingLabel, sizeof(compactingLabel));
  saveLabelField("endLbl", "endLbl", endedLabel, sizeof(endedLabel));
  saveLabelField("qLbl", "qLbl", questionFallbackLabel, sizeof(questionFallbackLabel));
  saveLabelField("toolBash", "toolBash", toolBashLabel, sizeof(toolBashLabel));
  saveLabelField("toolRead", "toolRead", toolReadLabel, sizeof(toolReadLabel));
  saveLabelField("toolWrite", "toolWrite", toolWriteLabel, sizeof(toolWriteLabel));
  saveLabelField("toolEdit", "toolEdit", toolEditLabel, sizeof(toolEditLabel));
  saveLabelField("toolAsk", "toolAsk", toolAskLabel, sizeof(toolAskLabel));
  configServer.send(
      200, "text/html",
      "<!doctype html><html><body style='font-family:-apple-system,sans-serif;"
      "background:#07090c;color:#4ade80;padding:2rem;text-align:center'>"
      "<h2>Listo</h2><p style='color:#999'>Ya puedes cerrar esta "
      "pestana.</p></body></html>");
  setupComplete = true;
}

void startConfigServer() {
  if (configServerRunning) return;
  configServer.on("/", HTTP_GET, handleConfigRoot);
  configServer.on("/setup", HTTP_GET, handleConfigRoot);
  configServer.on("/save", HTTP_POST, handleConfigSave);
  configServer.begin();
  configServerRunning = true;
}

// ---------- Improv WiFi (primary setup path, over USB) ----------

void onImprovWifiConnected(const char *ssid, const char *password) {
  strncpy(savedSsid, ssid, sizeof(savedSsid) - 1);
  strncpy(savedPassword, password, sizeof(savedPassword) - 1);
  prefs.putString("ssid", savedSsid);
  prefs.putString("pass", savedPassword);
  Serial.println("Improv: WiFi conectado, credenciales guardadas.");
  showLines("WiFi OK", mdnsAddressLine());
  startConfigServer();
}

void onImprovWifiError(ImprovTypes::Error err) {
  Serial.print("Improv error: ");
  Serial.println((int)err);
}

// The Improv library's own default tryConnectToWifi() blocks on delay() in a
// loop that never services Improv -- harmless on its own (the browser's
// WIFI_SETTINGS timeout is 30s, well over this loop's 10s worst case), but
// it leaves the serial link completely silent while it runs, which reads
// exactly like a hang from the browser side. Providing our own means the
// link stays alive and any transient stall doesn't masquerade as one.
bool customConnectWiFi(const char *ssid, const char *password) {
  WiFi.mode(WIFI_STA);
  if (WiFi.status() == WL_CONNECTED) {
    WiFi.disconnect();
    delay(100);
  }
  WiFi.begin(ssid, password);
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 15000) {
    improvSerial.handleSerial();
    delay(20);
  }
  return WiFi.status() == WL_CONNECTED;
}

// ---------- Captive portal (fallback setup path, phone-based) ----------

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
  // WiFiManager persists WiFi credentials itself via the ESP32's own
  // WiFi.begin() NVS cache, so a plain WiFi.begin() with no args
  // reconnects next boot without us tracking ssid/password separately
  // for this path.

  showLines("WiFi OK", mdnsAddressLine());
  delay(800);
}

// Fast path on every boot after the first: try Improv-saved credentials
// directly, no USB or phone needed if they still work.
//
// Must keep servicing Improv during this wait: esp-web-tools gives a
// freshly-flashed device only ~10s to answer Improv before giving up on
// the browser-based WiFi step. A device reflashed WITHOUT erasing already
// has savedSsid set, so it lands here immediately -- if this loop didn't
// service Improv too, the two ~10s windows would race and Improv would
// almost always lose, silently skipping the WiFi step after every
// non-erase reflash.
bool tryReconnectSavedWifi() {
  if (strlen(savedSsid) == 0) return false;
  showLines("Conectando...", savedSsid);
  WiFi.mode(WIFI_STA);
  WiFi.begin(savedSsid, savedPassword);
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 10000) {
    improvSerial.handleSerial();
    delay(20);
  }
  return WiFi.status() == WL_CONNECTED;
}

// First-time (or failed-reconnect) setup: offer Improv over USB for
// IMPROV_WINDOW_MS; if nothing happens and WiFi never connects, fall back
// to the phone-based captive portal so the device stays configurable even
// away from a computer.
void runFirstTimeSetup() {
  showLines("SETUP MODE", "USB o WiFi...");
  unsigned long start = millis();
  while (millis() - start < IMPROV_WINDOW_MS) {
    improvSerial.handleSerial();
    if (configServerRunning) {
      configServer.handleClient();
      if (setupComplete) return; // done via Improv + onboard webpage
    }
    delay(10);
  }

  if (WiFi.status() == WL_CONNECTED) {
    // Connected via Improv but the Bridge URL step wasn't finished yet --
    // keep serving the config page a while longer instead of giving up.
    unsigned long configStart = millis();
    while (!setupComplete && millis() - configStart < CONFIG_SERVER_WINDOW_MS) {
      improvSerial.handleSerial();
      configServer.handleClient();
      delay(10);
    }
    return;
  }

  // No Improv activity, no connection -- fall back to the captive portal.
  while (WiFi.status() != WL_CONNECTED || strlen(bridgeUrl) == 0) {
    runSetupPortal();
  }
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

// Maps a raw tool name from Claude Code's hooks (currentTool) to a
// customized label, for the handful of tools common enough to be worth
// re-labeling. Anything else shows as-is, same as before this existed.
const char *resolveToolLabel(const char *tool) {
  if (strcmp(tool, "Bash") == 0) return toolBashLabel;
  if (strcmp(tool, "Read") == 0) return toolReadLabel;
  if (strcmp(tool, "Write") == 0) return toolWriteLabel;
  if (strcmp(tool, "Edit") == 0) return toolEditLabel;
  if (strcmp(tool, "AskUserQuestion") == 0) return toolAskLabel;
  return tool;
}

void draw() {
  char dot = lastPollOk ? '*' : 'x';

  const char *label = strlen(project) > 0 ? project : (strlen(model) > 0 ? model : "claude code");
  char row0[17];
  snprintf(row0, sizeof(row0), "%-15.15s%c", label, dot);

  char row1[17];
  if (strcmp(status, "question") == 0) {
    const char *questionText = strlen(message) > 0 ? message : questionFallbackLabel;
    snprintf(row1, sizeof(row1), "%-16.16s", questionText);
  } else if (strcmp(status, "compacting") == 0) {
    snprintf(row1, sizeof(row1), "%-16.16s", compactingLabel);
  } else if (strcmp(status, "ended") == 0) {
    snprintf(row1, sizeof(row1), "%-16.16s", endedLabel);
  } else if (strcmp(status, "ready") == 0) {
    if (contextPct >= 0) {
      snprintf(row1, sizeof(row1), "%-12.12s%3d%%", readyLabel, contextPct);
    } else {
      snprintf(row1, sizeof(row1), "%-16.16s", readyLabel);
    }
  } else { // working
    const char *toolLabel = strlen(currentTool) > 0 ? resolveToolLabel(currentTool) : workingLabel;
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

  // Put the radio in a known state before anything can possibly touch it --
  // GET_WIFI_NETWORKS (ImprovWiFiLibrary's getAvailableWifiNetworks(), via
  // WiFi.scanNetworks()) can be requested this early, right after a fresh
  // erase, before tryReconnectSavedWifi() would otherwise ever call
  // WiFi.mode() itself (it returns immediately when savedSsid is empty).
  // Cheap, non-blocking call -- doesn't meaningfully eat into the early
  // Improv-response budget below. (Turned out not to be why the network
  // scan was coming back empty -- see firmware/README.md's "Required
  // one-line patch to the Improv WiFi Library" note for the real bug --
  // but still correct/worth keeping defensively.)
  WiFi.mode(WIFI_STA);

  // Improv must start responding as early as physically possible: ESP Web
  // Tools probes for it right after the post-flash reset, with a short
  // timeout, racing against the ESP32's own boot time. Everything else
  // (LCD init, NVS/Preferences -- both take a real, variable amount of
  // time, worse right after a fresh flash-erase) has to wait until AFTER
  // this window, or the detection handshake gets missed entirely.
  improvSerial.setDeviceInfo(ImprovTypes::ChipFamily::CF_ESP32, "Buzzy",
                              "1.0.0", "Buzzy",
                              "http://{LOCAL_IPV4}/setup");
  improvSerial.onImprovConnected(onImprovWifiConnected);
  improvSerial.onImprovError(onImprovWifiError);
  improvSerial.setCustomConnectWiFi(customConnectWiFi);
  unsigned long improvEarlyStart = millis();
  while (millis() - improvEarlyStart < 2500) {
    improvSerial.handleSerial();
    delay(5);
  }

  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  // BOOT held low at reset -> reopen /setup after connecting, even with
  // saved WiFi + bridge. Checked once, this early, before anything slow.
  pinMode(BOOT_BUTTON_PIN, INPUT_PULLUP);
  delay(20);
  forceSetup = (digitalRead(BOOT_BUTTON_PIN) == LOW);

  Wire.begin(LCD_SDA, LCD_SCL);
  uint8_t addr = detectLcdAddress();
  lcd = new LiquidCrystal_I2C(addr, 16, 2);
  lcd->init();
  lcd->backlight();

  prefs.begin("claude-code-mon", false);
  String savedBridge = prefs.getString("bridge", "");
  savedBridge.toCharArray(bridgeUrl, sizeof(bridgeUrl));
  String s1 = prefs.getString("ssid", "");
  s1.toCharArray(savedSsid, sizeof(savedSsid));
  String s2 = prefs.getString("pass", "");
  s2.toCharArray(savedPassword, sizeof(savedPassword));
  prefs.getString("workLbl", workingLabel).toCharArray(workingLabel, sizeof(workingLabel));
  prefs.getString("readyLbl", readyLabel).toCharArray(readyLabel, sizeof(readyLabel));
  prefs.getString("compLbl", compactingLabel).toCharArray(compactingLabel, sizeof(compactingLabel));
  prefs.getString("endLbl", endedLabel).toCharArray(endedLabel, sizeof(endedLabel));
  prefs.getString("qLbl", questionFallbackLabel).toCharArray(questionFallbackLabel, sizeof(questionFallbackLabel));
  prefs.getString("toolBash", toolBashLabel).toCharArray(toolBashLabel, sizeof(toolBashLabel));
  prefs.getString("toolRead", toolReadLabel).toCharArray(toolReadLabel, sizeof(toolReadLabel));
  prefs.getString("toolWrite", toolWriteLabel).toCharArray(toolWriteLabel, sizeof(toolWriteLabel));
  prefs.getString("toolEdit", toolEditLabel).toCharArray(toolEditLabel, sizeof(toolEditLabel));
  prefs.getString("toolAsk", toolAskLabel).toCharArray(toolAskLabel, sizeof(toolAskLabel));

  bool connected = tryReconnectSavedWifi();
  if (!connected) {
    runFirstTimeSetup();
  } else if (forceSetup) {
    startConfigServer();
    showLines("RECONFIGURAR", mdnsAddressLine());
    delay(2500);
  }

  if (strlen(bridgeUrl) == 0) {
    // Connected but never got a Bridge URL (e.g. config page closed early)
    // -- keep it reachable so it can be finished later without a reflash.
    startConfigServer();
  }

  showLines("BUZZY", "conectando...");
  delay(500);
  poll();
  draw();
}

void loop() {
  static unsigned long lastPoll = 0;
  unsigned long now = millis();

  improvSerial.handleSerial();
  if (configServerRunning) configServer.handleClient();

  ensureWifi();
  ensureMDNS();

  if (now - lastPoll >= POLL_INTERVAL_MS) {
    lastPoll = now;
    poll();
    draw();
  }

  delay(20);
}
