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
// ---------- WiFi setup ----------
//
// Improv Wi-Fi, browser-based, over USB: flash from /flash in a browser
// that supports Web Serial (Chrome/Edge desktop). Right after flashing,
// the SAME browser tab offers a WiFi network picker over the USB cable.
// Once connected, the device serves its own tiny setup page (this is what
// the "visit device" link/button points you to) asking for exactly one
// more thing: the Bridge URL. Submit it there, done, all in one tab.
//
// There used to be a second, phone-based path here: a WiFiManager captive
// portal AP the device opened itself if Improv/USB pairing failed. Removed
// (2026-08-24) -- confirmed live that WiFiManager's autoConnect() with no
// second argument opens a completely OPEN access point, and its own config
// portal has zero HTTP auth (its auth code exists but is hardcoded off:
// `bool testauth = false; if(!testauth) return;`). Combined with the
// bridge token added for GET/POST /api/hook, anyone in WiFi range could
// connect to that open AP, repoint Bridge URL at a server of their own,
// and have the device hand over its auth token on the very next poll. Not
// worth the ~39KB of flash either, once Improv/USB pairing got this
// reliable (mDNS, wide reset-retry window, network scan, BOOT-reconfigure
// with a visible prompt). If Improv/USB pairing never succeeds, the device
// now just keeps waiting for it indefinitely instead of falling back to
// an AP -- see runFirstTimeSetup(). If a saved WiFi network genuinely
// stops working, ensureWifi() escalates from quiet reconnect() retries to
// a full WiFi.begin() cycle, forever, no AP either -- the only way back in
// at that point is BOOT-reconfigure once it's reachable on some network,
// or a fresh /flash pairing.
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
// "ArduinoJson", "Improv WiFi Library". Board package:
// "esp32 by Espressif Systems", board "ESP32 Dev Module". (End users
// flashing from /flash need none of this — it's only for building from
// source.)

#include <ArduinoJson.h>
#include <ESPmDNS.h>
#include <ctype.h>
#include <HTTPClient.h>
#include <ImprovWiFiLibrary.h>
#include <LiquidCrystal_I2C.h>
#include <Preferences.h>
#include <Update.h>
#include <WebServer.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <Wire.h>
#include <esp_ota_ops.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <freertos/semphr.h>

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
// How long to retry the lightweight WiFi.reconnect() before escalating to
// a full WiFi.begin() cycle (see ensureWifi()) -- no captive-portal
// fallback exists anymore, see the WiFi setup note above.
static const unsigned long WIFI_RECONNECT_GRACE_MS = 30000;
// First-time setup only: how long to wait for Improv (browser-over-USB)
// activity per cycle before showing the "still waiting" screen again. Was
// 45s originally -- confirmed live that's not enough: the browser's own
// reset-retry loop (cycling through several reset waveforms, since this
// board's auto-reset circuit isn't reliably one-shot) plus normal human
// time filling in the WiFi form can both easily eat past 45s combined.
// Back when there was still a captive-portal fallback, running out this
// window meant the device gave up on USB and opened that AP instead,
// silently dropping any WIFI_SETTINGS sent right after (that portal's own
// blocking loop didn't service Improv). No such fallback exists anymore --
// running out this window now just shows a brief status screen and starts
// another identical window, forever (see runFirstTimeSetup()) -- but 5
// minutes is still a reasonable per-cycle length, and matches
// CONFIG_SERVER_WINDOW_MS below.
static const unsigned long IMPROV_WINDOW_MS = 300000;
// How long the onboard /setup config page stays reachable waiting for the
// Bridge URL to be submitted, once WiFi connects via Improv.
static const unsigned long CONFIG_SERVER_WINDOW_MS = 300000;

// ---------- OTA updates ----------
// Must be bumped by hand alongside public/firmware/claude-code-monitor-lcd
// .manifest.json's "version" field on every release -- this is the only
// thing checkForOtaUpdate() compares against to decide whether a newer
// build is available. The partition table already has two ~1.25MB OTA app
// slots (app0/app1, confirmed by decoding the compiled partitions.bin) --
// no repartition/full-erase needed for any already-flashed device.
#define FIRMWARE_VERSION "1.3.16"
static const char *OTA_MANIFEST_URL =
    "https://claude-api-kappa.vercel.app/firmware/claude-code-monitor-lcd.manifest.json";
static const char *OTA_BIN_URL =
    "https://claude-api-kappa.vercel.app/firmware/claude-code-monitor-lcd.bin";
// How often to check for a new version once running normally. The very
// first check happens OTA_INITIAL_CHECK_DELAY_MS after boot instead of
// immediately, so a fresh boot's early Improv/WiFi/config-portal windows
// never race against an update check.
static const unsigned long OTA_CHECK_INTERVAL_MS = 6UL * 60 * 60 * 1000;
static const unsigned long OTA_INITIAL_CHECK_DELAY_MS = 20000;

LiquidCrystal_I2C *lcd = nullptr;
Preferences prefs;
ImprovWiFi improvSerial(&Serial);
WebServer configServer(80);
TaskHandle_t pollTaskHandle = nullptr;

char bridgeUrl[128] = "";
char savedSsid[64] = "";
char savedPassword[64] = "";
// Bearer token the bridge requires on every /api/hook request (48 hex
// chars from crypto.randomBytes(24) -- see src/lib/monitor-token.ts /
// bridge-server.js's AUTH_TOKEN). Auto-filled by the /flash wizard from
// its /whoami probe during pairing, same as bridgeUrl; empty here just
// means poll requests go out without an Authorization header and the
// bridge 401s them (lastPollOk goes false, same as any other poll
// failure -- no separate error UI needed for this).
char authToken[80] = "";
// Optional: which project's session this device should show, sent as
// ?project=<name> on every poll. Empty (the default) keeps the old
// behavior -- whichever Claude Code session posted to the bridge most
// recently -- which is all a single-session setup ever needs. Only
// matters if the bridge sees more than one concurrent session; see
// bridge-server.js / hook/route.ts's sessions map.
char watchProject[64] = "";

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
// Shown when watchProject is set but the bridge has no session matching
// it right now (status:"idle" from the bridge -- see watchProject above).
char idleLabel[17] = "SIN SESION";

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
int inputTokens = -1;
int outputTokens = -1;
bool lastPollOk = false;

bool configServerRunning = false;
bool setupComplete = false;
bool forceSetup = false;

// ---------- Extra rotating screens ----------
// The main status screen (project/status/context%) always shows first;
// these are optional extras that take turns with it every SCREEN_ROTATE_MS
// while there's an active session (working/ready) -- off by default so a
// freshly-flashed device behaves exactly as before until someone opts in
// via /setup. Never shown in place of a state that needs attention
// (question/compacting/ended) or "no session" -- draw() forces
// currentScreen back to 0 for those.
bool screenTokensEnabled = false;
bool screenNetworkEnabled = false;
int currentScreen = 0;
const unsigned long SCREEN_ROTATE_MS = 4000;

// ---------- Dual-core polling ----------
// The HTTP GET to the bridge (poll(), below) used to run inline in loop() on
// Core 1 -- the same core driving the LCD, buzzer, Improv, mDNS and the
// config webserver. Its 3s timeout meant a slow/unreachable bridge froze
// all of those for up to 3s every POLL_INTERVAL_MS, not just the display.
// Arduino-ESP32 already pins loop() to Core 1 and runs the WiFi/BT stack's
// own internals on Core 0 -- pollTask below joins it there, so a stalled
// bridge only ever delays the NEXT status update, never the UI. Guarded by
// pollMutex since it's the only state shared across the two cores; only the
// network request + JSON parse happen on Core 0, everything else (buzzer
// timing, sound-on-change decisions, draw()) stays on Core 1 in loop().
SemaphoreHandle_t pollMutex = nullptr;
volatile bool pollDirty = false;
char sharedStatus[16] = "working";
char sharedProject[64] = "";
char sharedModel[32] = "";
char sharedTool[32] = "";
char sharedMessage[128] = "";
int sharedContextPct = -1;
int sharedInputTokens = -1;
int sharedOutputTokens = -1;
bool sharedPollOk = false;

// While status stays "question", nudge again periodically instead of
// beeping once and going silent -- a single beep is easy to miss if
// you're away from the desk.
static unsigned long lastQuestionReminder = 0;

// ---------- Sound design ----------
// Confirmed live 2026-08-23 against actual hardware (a sweep from 220Hz to
// 4000Hz via tone(), user listened and heard clearly distinct pitches) --
// this buzzer DOES respond to drive frequency despite being sold/labeled
// "active": tone()'s LEDC-PWM square wave on BUZZER_PIN changes the
// audible tone, not just on/off timing. Melodies, not just rhythms.
//
// Each state's sound is a small note sequence, customizable from /setup
// and the /flash wizard without a reflash -- same pattern as the LCD text
// labels. Format: comma-separated "freq:durationMs" pairs, freq==0 is a
// rest (silence for durationMs). E.g. "659:90,0:30,880:90" = E5 for 90ms,
// 30ms of silence, A5 for 90ms. Common note frequencies (Hz), for anyone
// hand-writing one: A4=440 C5=523 E5=659 G5=784 A5=880 C6=1047 E6=1319
// G6=1568.
char workingMelody[128] = "880:40";
char readyMelody[128] = "659:90,0:30,880:90,0:30,1319:250";
char questionMelody[128] = "880:80,0:50,659:80,0:50,880:80,0:50,659:80";

// 0-100, customizable from /setup and the /flash wizard. There's no
// physical volume control on this board (a 2-pin buzzer wired straight to
// a GPIO, no amplifier/potentiometer) -- this instead scales the PWM duty
// cycle ledcWriteTone() sets up for each note. ledcWriteTone() always
// configures a 10-bit-resolution timer and sets duty to 0x1FF (511, ~50%
// -- confirmed by reading esp32-hal-ledc.c directly, not assumed): 50%
// duty is the loudest a square wave gets, so scaling duty down from there
// (less time high per cycle, less average energy into the buzzer) is a
// real hardware volume knob, not just a rhythm trick. Purely additive to
// the pitch discovery above -- same mechanism (LEDC PWM), one more axis
// of control.
int buzzerVolume = 80;

// Parses and plays one melody string in place -- no allocation, doesn't
// mutate the source buffer (so the same char[] can be replayed and still
// shown back correctly in the /setup form). Stops at the first token that
// doesn't parse as "freq:duration" -- a malformed/partial value (e.g. a
// user mid-edit) just plays whatever prefix is valid instead of erroring.
//
// Parses a plain non-negative decimal integer at *p, advancing *p past the
// digits it consumed. Used instead of sscanf()/atoi() here and in
// versionGreater() below -- confirmed via nm --size-sort on the compiled
// .elf that this project's only sscanf() calls were the sole reason the
// full newlib scanf family (__ssvfscanf_r + __ssvfiscanf_r, ~16KB) got
// linked in for two integer parses. Same parsing behavior (missing/
// malformed digits leave the output at whatever it was initialized to),
// none of that link-time cost.
bool parseUInt(const char **p, int *out) {
  const char *start = *p;
  int value = 0;
  while (**p >= '0' && **p <= '9') {
    value = value * 10 + (**p - '0');
    (*p)++;
  }
  if (*p == start) return false;
  *out = value;
  return true;
}

void playMelody(const char *melody) {
  uint32_t duty = (511UL * (uint32_t)constrain(buzzerVolume, 0, 100)) / 100;
  const char *p = melody;
  while (*p) {
    int freq = 0, dur = 0;
    if (!parseUInt(&p, &freq) || *p != ':') break;
    p++; // skip ':'
    if (!parseUInt(&p, &dur) || dur <= 0) break;
    if (freq > 0 && duty > 0) {
      ledcWriteTone(BUZZER_PIN, freq);  // resets duty to ~50% (0x1FF)
      ledcWrite(BUZZER_PIN, duty);      // ...immediately scaled to buzzerVolume
      delay(dur);
      ledcWrite(BUZZER_PIN, 0);
    } else {
      delay(dur);
    }
    while (*p == ',') p++;
  }
}

void soundWorking() {
  playMelody(workingMelody);
}

void soundReady() {
  playMelody(readyMelody);
}

void soundQuestion() {
  playMelody(questionMelody);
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

// Same shape as configField() but a number input clamped to [0, 100] --
// used only for buzzerVolume so far.
String percentField(const char *name, const char *label, int value) {
  return "<label style='font-size:13px;color:#aaa'>" + String(label) + "</label><br>" +
         "<input type='number' min='0' max='100' name='" + String(name) +
         "' style='width:100%;padding:10px;margin:8px 0;background:#111;color:#eee;"
         "border:1px solid #333;border-radius:6px' value='" + String(value) + "'><br>";
}

// A checkbox field -- HTML only sends the field at all when it's checked,
// so (unlike configField/percentField) there's no separate "hasArg but
// empty" case to worry about in the handler: hasArg(name) itself IS the
// value.
String checkboxField(const char *name, const char *label, bool checked) {
  return "<label style='font-size:14px;color:#eee;display:flex;"
         "align-items:center;gap:8px;margin:10px 0'><input type='checkbox' "
         "name='" + String(name) + "' value='1'" + (checked ? " checked" : "") +
         " style='width:18px;height:18px'>" + String(label) + "</label>";
}

// A sound field: a preset <select> (optionsHtml, caller-supplied <option>
// tags) + a "Probar" button that plays the CURRENTLY selected value on the
// real buzzer via /preview-sound (see handlePreviewSound()) + the raw
// "freq:ms" text input, hidden unless "Personalizado..." is picked or the
// saved value doesn't match any preset. The shared <script> block at the
// bottom of handleConfigRoot() wires onMelSel()/testMel() and does the
// once-on-load "does this match a preset" check.
String melodyField(const char *name, const char *label, const char *value, const char *optionsHtml) {
  return "<label style='font-size:13px;color:#aaa'>" + String(label) + "</label><br>"
         "<div style='display:flex;gap:8px'>"
         "<select id='" + String(name) + "_sel' onchange='onMelSel(\"" + String(name) + "\")' "
         "style='flex:1;padding:10px;margin:8px 0;background:#111;color:#eee;"
         "border:1px solid #333;border-radius:6px'>" + String(optionsHtml) +
         "<option value='custom'>Personalizado…</option></select>"
         "<button type='button' onclick='testMel(\"" + String(name) + "\")' "
         "style='padding:10px 14px;margin:8px 0;background:#222;color:#eee;"
         "border:1px solid #333;border-radius:6px'>▶</button></div>"
         "<input id='" + String(name) + "' name='" + String(name) + "' maxlength='127' value='" +
         String(value) + "' style='display:none;width:100%;padding:10px;margin:8px 0;"
         "background:#111;color:#eee;border:1px solid #333;border-radius:6px'>";
}

// Every config-server endpoint needs some proof of already knowing the
// bridge token, once one is saved -- otherwise anyone on the LAN who
// reaches this device's IP could read that token straight out of
// /setup's own HTML (the "token" field's value=...), completely undoing
// the auth just added to the bridge itself (confirmed as the actual gap
// -- the whole point of that token is to stop exactly this kind of LAN
// read). A browser navigating here directly (viewing /setup, clicking
// "Probar"/"buscar actualizacion") gets a native HTTP Basic Auth prompt;
// the browser caches and resends it for the rest of that visit. Before a
// token exists (freshly paired -- the same brief post-pairing window
// this page was already reachable during before any of this existed),
// nothing is required at all.
bool requireConfigAuth() {
  if (strlen(authToken) == 0) return true;
  if (configServer.authenticate("buzzy", authToken)) return true;
  configServer.requestAuthentication(BASIC_AUTH, "Buzzy");
  return false;
}

void handleConfigRoot() {
  if (!requireConfigAuth()) return;
  String html =
      "<!doctype html><html><head><meta name='viewport' "
      "content='width=device-width,initial-scale=1'>"
      "<title>Buzzy</title></head>"
      "<body style='font-family:-apple-system,sans-serif;background:#07090c;"
      "color:#eee;padding:2rem;max-width:420px;margin:0 auto'>"
      "<h2 style='color:#22d3ee'>Buzzy</h2>"
      "<p style='color:#999;font-size:14px'>WiFi conectado. Un ultimo dato:</p>"
      "<form id='cfgForm' method='POST' action='/save'>" +
      configField("bridge", "Bridge URL (IP local de tu Mac)", bridgeUrl, "http://192.168.1.50:4317", 127) +
      configField("token", "Token del bridge (se autocompleta al flashear)", authToken, "", 79) +
      "<p style='color:#999;font-size:14px;margin-top:20px'>Solo si corres varias "
      "sesiones de Claude Code a la vez en ese Mac -- deja vacio para mostrar la "
      "mas reciente, como antes:</p>" +
      configField("project", "Proyecto a monitorear (opcional)", watchProject, "mi-repo", 63) +
      "<p style='color:#999;font-size:14px;margin-top:20px'>Mensajes de la pantalla "
      "(opcional, 16 caracteres):</p>" +
      configField("workLbl", "Trabajando (sin herramienta activa)", workingLabel, "TRABAJANDO", 16) +
      configField("readyLbl", "Listo", readyLabel, "LISTO", 16) +
      configField("compLbl", "Compactando", compactingLabel, "COMPACTANDO...", 16) +
      configField("endLbl", "Sesion terminada", endedLabel, "SESION TERMINADA", 16) +
      configField("qLbl", "Esperando respuesta (sin detalle)", questionFallbackLabel, "TE NECESITA", 16) +
      configField("idleLbl", "Sin sesion (con filtro de proyecto)", idleLabel, "SIN SESION", 16) +
      "<p style='color:#999;font-size:14px;margin-top:20px'>Sonidos -- elige uno y dale a "
      "&#9654; para escucharlo (en el buzzer real), o 'Personalizado...' para escribir el tuyo.</p>" +
      melodyField("workMel", "Trabajando", workingMelody,
          "<option value='880:40'>Corto</option>"
          "<option value='880:30,0:20,880:30'>Doble corto</option>"
          "<option value='440:40'>Grave</option>"
          "<option value='0:1'>Silencio</option>") +
      melodyField("readyMel", "Listo", readyMelody,
          "<option value='659:90,0:30,880:90,0:30,1319:250'>Carrillón</option>"
          "<option value='880:80,0:60,880:120'>Doble beep</option>"
          "<option value='1319:100,0:20,880:100,0:20,659:200'>Descendente</option>"
          "<option value='880:150'>Simple</option>") +
      melodyField("qMel", "Esperando respuesta", questionMelody,
          "<option value='880:80,0:50,659:80,0:50,880:80,0:50,659:80'>Alerta</option>"
          "<option value='1047:100,0:80,1047:100,0:80,1047:200'>Triple beep</option>"
          "<option value='659:150,0:30,880:150,0:30,659:150,0:30,880:150'>Sirena</option>"
          "<option value='1047:50,0:30,1047:50,0:30,1047:50,0:30,1047:50,0:30,1047:150'>Urgente</option>") +
      percentField("volume", "Volumen (0-100 -- no hay potenciometro, esto escala el PWM)", buzzerVolume) +
      "<p style='color:#999;font-size:14px;margin-top:20px'>Nombres de herramientas "
      "(opcional, 16 caracteres):</p>" +
      configField("toolBash", "Bash", toolBashLabel, "BASH", 16) +
      configField("toolRead", "Read", toolReadLabel, "LEYENDO", 16) +
      configField("toolWrite", "Write", toolWriteLabel, "ESCRIBIENDO", 16) +
      configField("toolEdit", "Edit", toolEditLabel, "EDITANDO", 16) +
      configField("toolAsk", "AskUserQuestion", toolAskLabel, "PREGUNTA", 16) +
      "<p style='color:#999;font-size:14px;margin-top:20px'>Pantallas adicionales -- "
      "rotan cada 4 segundos junto con la de arriba mientras hay una sesion "
      "trabajando o lista:</p>" +
      checkboxField("screenTokens", "Tokens y modelo", screenTokensEnabled) +
      checkboxField("screenNetwork", "Red e IP", screenNetworkEnabled) +
      "<button type='submit' id='saveBtn' style='padding:12px 24px;background:#22d3ee;"
      "color:#07090c;border:none;border-radius:8px;font-weight:600'>"
      "Guardar</button>"
      "</form>"
      "<p style='margin-top:24px;font-size:12px;color:#666'>Firmware v" FIRMWARE_VERSION
      " -- <a href='/ota-check' style='color:#22d3ee'>buscar actualizacion ahora</a>"
      "</p>"
      "<div id='toast' style='position:fixed;left:50%;bottom:24px;"
      "transform:translateX(-50%);padding:12px 20px;border-radius:8px;"
      "font-weight:600;opacity:0;transition:opacity .3s;pointer-events:none'></div>"
      // Wires melodyField()'s selects/buttons: picking a preset copies its
      // value into the paired hidden text input (still what actually gets
      // submitted); "Personalizado..." reveals that input instead. On load,
      // each select is pre-set to match the saved value, or to "custom"
      // (revealing the input) if it doesn't match any preset. The form
      // itself submits via fetch() instead of a native POST so saving stays
      // on this page (a toast confirms it) -- lets you tweak several
      // things in a row without the page navigating away and losing your
      // place each time.
      "<script>"
      "function onMelSel(n){var s=document.getElementById(n+'_sel');var i=document.getElementById(n);"
      "if(s.value==='custom'){i.style.display='block';}else{i.value=s.value;i.style.display='none';}}"
      "function testMel(n){var i=document.getElementById(n);"
      "fetch('/preview-sound?m='+encodeURIComponent(i.value));}"
      "function toast(msg,ok){var t=document.getElementById('toast');t.textContent=msg;"
      "t.style.background=ok?'#134e2a':'#4c1d1d';t.style.color=ok?'#4ade80':'#f87171';"
      "t.style.opacity='1';clearTimeout(window._tt);"
      "window._tt=setTimeout(function(){t.style.opacity='0';},2500);}"
      "document.getElementById('cfgForm').addEventListener('submit',function(e){"
      "e.preventDefault();var b=document.getElementById('saveBtn');"
      "b.disabled=true;b.textContent='Guardando...';"
      "var fd=new FormData(e.target);var p=new URLSearchParams();"
      "fd.forEach(function(v,k){p.append(k,v);});"
      "fetch('/save',{method:'POST',"
      "headers:{'Content-Type':'application/x-www-form-urlencoded'},body:p.toString()})"
      ".then(function(r){b.disabled=false;b.textContent='Guardar';"
      "toast(r.ok?'Guardado':'Error al guardar',r.ok);})"
      ".catch(function(){b.disabled=false;b.textContent='Guardar';"
      "toast('Error al guardar',false);});});"
      "window.addEventListener('load',function(){"
      "['workMel','readyMel','qMel'].forEach(function(n){"
      "var s=document.getElementById(n+'_sel');var i=document.getElementById(n);var f=false;"
      "for(var j=0;j<s.options.length;j++){if(s.options[j].value===i.value){s.value=i.value;f=true;break;}}"
      "if(!f){s.value='custom';i.style.display='block';}});});"
      "</script>"
      "</body></html>";
  configServer.send(200, "text/html", html);
}

// Manual trigger for anyone who doesn't want to wait for the next
// OTA_CHECK_INTERVAL_MS window (e.g. right after a new version ships).
// Responds first so the browser gets a page even though a found update
// reboots the device moments later.
void handleOtaCheckRequest() {
  if (!requireConfigAuth()) return;
  configServer.send(
      200, "text/html",
      "<!doctype html><html><body style='font-family:-apple-system,sans-serif;"
      "background:#07090c;color:#eee;padding:2rem;text-align:center'>"
      "<h2>Buscando actualizacion...</h2><p style='color:#999'>Si hay una nueva "
      "version, el dispositivo se reiniciara solo en unos segundos. Si no, no "
      "pasa nada mas.</p></body></html>");
  delay(150); // let the response above actually flush first
  checkForOtaUpdate();
}

// Plays a "freq:ms" string on the real buzzer immediately -- the ▶ button
// next to each melodyField() select. Takes the value straight from the
// form field (?m=...), not the saved workingMelody/readyMelody/
// questionMelody globals, so previewing works before hitting Guardar too.
// Bounded, human-triggered, sub-second blocking (playMelody() itself) is
// fine here, same as OTA's "Actualizando..." -- unlike poll()'s old
// automatic-every-2s blocking, this only ever runs when someone presses
// the button.
void handlePreviewSound() {
  if (!requireConfigAuth()) return;
  if (configServer.hasArg("m")) {
    char buf[128];
    strncpy(buf, configServer.arg("m").c_str(), sizeof(buf) - 1);
    buf[sizeof(buf) - 1] = '\0';
    playMelody(buf);
  }
  configServer.send(204, "text/plain", "");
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
// device's own /setup page hit the same handler. Auth is special-cased
// here (not just requireConfigAuth()) because the wizard's POST is a
// no-cors fetch() -- no-cors mode restricts outgoing headers to a
// CORS-safelisted set that does NOT include Authorization, so it can't
// send Basic Auth like a normal browser navigation can. It always sends
// the current bridge token as the ordinary "token" form field though (the
// same field this handler saves as the new authToken) -- submitting a
// value that already matches what's saved is itself proof of knowing it,
// so that's accepted as authentication too. If the wizard couldn't reach
// any bridge, it won't have a token to send, and a device that already
// has one saved will (correctly) refuse the save rather than silently
// overwrite its Bridge URL for anyone who can merely reach it over the
// LAN. A direct form submission from /setup's own page doesn't send this
// either, but DOES carry the Basic Auth the browser already cached from
// loading that page (requireConfigAuth() below covers that case).
void handleConfigSave() {
  bool bodyTokenOk = strlen(authToken) > 0 && configServer.hasArg("token") &&
                      configServer.arg("token") == authToken;
  if (!bodyTokenOk && !requireConfigAuth()) return;

  if (configServer.hasArg("bridge")) {
    strncpy(bridgeUrl, configServer.arg("bridge").c_str(), sizeof(bridgeUrl) - 1);
    prefs.putString("bridge", bridgeUrl);
  }
  if (configServer.hasArg("token")) {
    strncpy(authToken, configServer.arg("token").c_str(), sizeof(authToken) - 1);
    prefs.putString("token", authToken);
  }
  // hasArg only (not saveLabelField's "non-empty" gate) -- an empty value
  // here is meaningful: it means "go back to watching the most recent
  // session", so it has to be possible to actually save it as empty.
  if (configServer.hasArg("project")) {
    strncpy(watchProject, configServer.arg("project").c_str(), sizeof(watchProject) - 1);
    prefs.putString("project", watchProject);
  }
  saveLabelField("workLbl", "workLbl", workingLabel, sizeof(workingLabel));
  saveLabelField("readyLbl", "readyLbl", readyLabel, sizeof(readyLabel));
  saveLabelField("compLbl", "compLbl", compactingLabel, sizeof(compactingLabel));
  saveLabelField("endLbl", "endLbl", endedLabel, sizeof(endedLabel));
  saveLabelField("qLbl", "qLbl", questionFallbackLabel, sizeof(questionFallbackLabel));
  saveLabelField("idleLbl", "idleLbl", idleLabel, sizeof(idleLabel));
  saveLabelField("workMel", "workMel", workingMelody, sizeof(workingMelody));
  saveLabelField("readyMel", "readyMel", readyMelody, sizeof(readyMelody));
  saveLabelField("qMel", "qMel", questionMelody, sizeof(questionMelody));
  if (configServer.hasArg("volume")) {
    buzzerVolume = constrain(configServer.arg("volume").toInt(), 0, 100);
    prefs.putInt("volume", buzzerVolume);
  }
  saveLabelField("toolBash", "toolBash", toolBashLabel, sizeof(toolBashLabel));
  saveLabelField("toolRead", "toolRead", toolReadLabel, sizeof(toolReadLabel));
  saveLabelField("toolWrite", "toolWrite", toolWriteLabel, sizeof(toolWriteLabel));
  saveLabelField("toolEdit", "toolEdit", toolEditLabel, sizeof(toolEditLabel));
  saveLabelField("toolAsk", "toolAsk", toolAskLabel, sizeof(toolAskLabel));
  // Checkboxes: absent from the POST body means unchecked, not "field
  // omitted" -- see checkboxField()'s comment. Always overwrite, matching
  // how the browser actually reports form state.
  screenTokensEnabled = configServer.hasArg("screenTokens");
  prefs.putBool("scrTok", screenTokensEnabled);
  screenNetworkEnabled = configServer.hasArg("screenNetwork");
  prefs.putBool("scrNet", screenNetworkEnabled);
  // The device's own /setup page saves via fetch() and shows a toast
  // in-page instead of navigating here (see handleConfigRoot()'s script);
  // the flashing wizard's POST is a no-cors fetch() that can't read this
  // response either way. Plain text is enough for both.
  configServer.send(200, "text/plain", "OK");
  setupComplete = true;
}

void startConfigServer() {
  if (configServerRunning) return;
  configServer.on("/", HTTP_GET, handleConfigRoot);
  configServer.on("/setup", HTTP_GET, handleConfigRoot);
  configServer.on("/save", HTTP_POST, handleConfigSave);
  configServer.on("/ota-check", HTTP_GET, handleOtaCheckRequest);
  configServer.on("/preview-sound", HTTP_GET, handlePreviewSound);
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

// First-time (or failed-reconnect) setup: offer Improv over USB, repeating
// IMPROV_WINDOW_MS-long cycles indefinitely until it succeeds -- no
// captive-portal fallback (see the WiFi setup note near the top of this
// file for why it was removed). If USB pairing is genuinely unreachable
// (device moved somewhere with no computer, or credentials got erased
// there), it just sits here waiting for someone to plug it into a
// computer and use /flash, however long that takes.
void runFirstTimeSetup() {
  while (true) {
    showLines("SETUP MODE", "Conecta por USB");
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
      if (setupComplete) return;
    }
    // Still nothing -- loop back and open another identical window rather
    // than ever falling back to an unauthenticated AP.
  }
}

// Transient WiFi drops (router reboot, brief interference) shouldn't need
// a human to walk over and reconfigure the device -- retry quietly for
// WIFI_RECONNECT_GRACE_MS with the lightweight WiFi.reconnect() (resumes
// the previous association), then escalate to a full WiFi.begin() cycle
// (same call tryReconnectSavedWifi() makes at boot -- re-does the whole
// handshake, covers more failure modes than reconnect() alone) and keep
// retrying that forever. No captive-portal fallback (see the WiFi setup
// note near the top of this file) -- if the saved credentials have
// genuinely changed, recovery is the same BOOT-hold -> mDNS -> /setup path
// used for any other reconfiguration, or a fresh /flash pairing.
void ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) return;

  static unsigned long disconnectedSince = 0;
  static bool wasConnected = true;
  static bool escalated = false;

  if (wasConnected) {
    disconnectedSince = millis();
    wasConnected = false;
    escalated = false;
    lastPollOk = false;
    Serial.println("WiFi perdido -- reintentando en silencio...");
  }

  if (!escalated && millis() - disconnectedSince > WIFI_RECONNECT_GRACE_MS) {
    Serial.println("WiFi no volvio tras 30s -- reintentando con WiFi.begin() completo.");
    escalated = true;
  }

  // Once escalated, keep calling WiFi.begin() (not just once -- it's
  // asynchronous, and one call often isn't enough to know if it'll
  // succeed) instead of falling back to reconnect() again.
  if (escalated) {
    WiFi.begin(savedSsid, savedPassword);
  } else {
    WiFi.reconnect();
  }
  delay(500);

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("WiFi reconectado.");
    wasConnected = true;
  }
}

// Percent-encodes src into dst (both plain char buffers) for use in a URL
// query value -- project/folder names routinely contain spaces. Keeps
// alnum and -_.~ literal, escapes everything else as %XX; truncates
// silently if dst is too small (dst is sized 3x+1 at every call site,
// enough for a fully-escaped watchProject).
void urlEncode(const char *src, char *dst, size_t dstSize) {
  static const char *hex = "0123456789ABCDEF";
  size_t o = 0;
  for (size_t i = 0; src[i] != '\0' && o + 4 < dstSize; i++) {
    unsigned char c = (unsigned char)src[i];
    if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
      dst[o++] = c;
    } else {
      dst[o++] = '%';
      dst[o++] = hex[(c >> 4) & 0xF];
      dst[o++] = hex[c & 0xF];
    }
  }
  dst[o] = '\0';
}

// Runs on Core 0 (pollTask). Does the network I/O + JSON parse only --
// never touches the LCD/buzzer/globals directly, so it can't race with
// loop() on Core 1. Writes its result into shared* under pollMutex and
// raises pollDirty for loop() to pick up.
void pollOnce() {
  if (WiFi.status() != WL_CONNECTED || strlen(bridgeUrl) == 0) {
    // Still raise pollDirty -- otherwise draw() never runs again while
    // disconnected and the 'x' connectivity dot goes stale on screen.
    xSemaphoreTake(pollMutex, portMAX_DELAY);
    sharedPollOk = false;
    pollDirty = true;
    xSemaphoreGive(pollMutex);
    return;
  }

  char url[320];
  if (strlen(watchProject) > 0) {
    char encoded[200];
    urlEncode(watchProject, encoded, sizeof(encoded));
    snprintf(url, sizeof(url), "%s/api/hook?project=%s", bridgeUrl, encoded);
  } else {
    snprintf(url, sizeof(url), "%s/api/hook", bridgeUrl);
  }

#if VERBOSE_SERIAL
  Serial.print("GET ");
  Serial.print(url);
  Serial.print(" -> ");
#endif

  HTTPClient http;
  if (!http.begin(url)) {
#if VERBOSE_SERIAL
    Serial.println("http.begin() fallo (URL invalida?)");
#endif
    xSemaphoreTake(pollMutex, portMAX_DELAY);
    sharedPollOk = false;
    pollDirty = true;
    xSemaphoreGive(pollMutex);
    return;
  }
  if (strlen(authToken) > 0) {
    char authHeader[96];
    snprintf(authHeader, sizeof(authHeader), "Bearer %s", authToken);
    http.addHeader("Authorization", authHeader);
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
    http.end();
    xSemaphoreTake(pollMutex, portMAX_DELAY);
    sharedPollOk = false;
    pollDirty = true;
    xSemaphoreGive(pollMutex);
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
    xSemaphoreTake(pollMutex, portMAX_DELAY);
    sharedPollOk = false;
    pollDirty = true;
    xSemaphoreGive(pollMutex);
    return;
  }

  xSemaphoreTake(pollMutex, portMAX_DELAY);
  sharedPollOk = true;
  strlcpy(sharedStatus, doc["status"] | "working", sizeof(sharedStatus));
  strlcpy(sharedProject, doc["project"] | "", sizeof(sharedProject));
  strlcpy(sharedModel, doc["model"] | "", sizeof(sharedModel));
  strlcpy(sharedTool, doc["currentTool"] | "", sizeof(sharedTool));
  strlcpy(sharedMessage, doc["message"] | "", sizeof(sharedMessage));
  sharedContextPct = doc["contextUsedPercent"] | -1;
  sharedInputTokens = doc["inputTokens"] | -1;
  sharedOutputTokens = doc["outputTokens"] | -1;
  pollDirty = true;
  xSemaphoreGive(pollMutex);
}

void pollTaskFn(void *param) {
  for (;;) {
    pollOnce();
    vTaskDelay(pdMS_TO_TICKS(POLL_INTERVAL_MS));
  }
}

// Runs on Core 1 (loop()). Copies the latest fetched values out of shared*
// into the display-facing globals, decides whether the status change
// deserves a sound, then draws. Kept separate from pollOnce() so buzzer
// timing (blocking delay() calls) never happens on the network-I/O core.
void applyPolledStatus() {
  xSemaphoreTake(pollMutex, portMAX_DELAY);
  lastPollOk = sharedPollOk;
  strlcpy(status, sharedStatus, sizeof(status));
  strlcpy(project, sharedProject, sizeof(project));
  strlcpy(model, sharedModel, sizeof(model));
  strlcpy(currentTool, sharedTool, sizeof(currentTool));
  strlcpy(message, sharedMessage, sizeof(message));
  contextPct = sharedContextPct;
  inputTokens = sharedInputTokens;
  outputTokens = sharedOutputTokens;
  pollDirty = false;
  xSemaphoreGive(pollMutex);

  if (!lastPollOk) {
    draw();
    return;
  }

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

  draw();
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

// How many screens are in the rotation right now -- 1 (main) plus whichever
// extras are enabled. Recomputed on every call instead of cached since it
// only changes when someone edits /setup, which is rare.
int screenCount() {
  int n = 1;
  if (screenTokensEnabled) n++;
  if (screenNetworkEnabled) n++;
  return n;
}

void advanceScreen() {
  currentScreen = (currentScreen + 1) % screenCount();
}

// "45231" -> "45k" -- raw token counts don't fit two-per-row otherwise.
// Rounds rather than truncates so e.g. 999.6k doesn't display as 999k then
// jump straight to 1000k.
void formatTokenCount(int tokens, char *buf, size_t bufSize) {
  if (tokens < 0) {
    snprintf(buf, bufSize, "?");
  } else if (tokens < 1000) {
    snprintf(buf, bufSize, "%d", tokens);
  } else if (tokens < 1000000) {
    snprintf(buf, bufSize, "%dk", (tokens + 500) / 1000);
  } else {
    snprintf(buf, bufSize, "%dM", (tokens + 500000) / 1000000);
  }
}

void drawTokensScreen() {
  char inBuf[8], outBuf[8];
  formatTokenCount(inputTokens, inBuf, sizeof(inBuf));
  formatTokenCount(outputTokens, outBuf, sizeof(outBuf));
  char row0[17];
  snprintf(row0, sizeof(row0), "IN %s OUT %s", inBuf, outBuf);
  char row1[17];
  snprintf(row1, sizeof(row1), "%-16.16s", strlen(model) > 0 ? model : "?");
  showLines(row0, row1);
}

// 1-5 signal bars instead of a raw dBm figure -- friendlier at a glance,
// same idea as a phone's signal icon.
int wifiSignalBars() {
  int rssi = WiFi.RSSI();
  if (rssi >= -50) return 5;
  if (rssi >= -60) return 4;
  if (rssi >= -70) return 3;
  if (rssi >= -80) return 2;
  return 1;
}

// "2h14m" / "3d05h" / "42m" -- fits the 6 columns freed up on row 0 by
// keeping "WIFI" right next to its bars instead of spread across the row.
void formatUptime(char *buf, size_t bufSize) {
  unsigned long mins = millis() / 60000UL;
  unsigned long hours = mins / 60;
  unsigned long days = hours / 24;
  if (days > 0) {
    snprintf(buf, bufSize, "%lud%02luh", days, hours % 24);
  } else if (hours > 0) {
    snprintf(buf, bufSize, "%luh%02lum", hours, mins % 60);
  } else {
    snprintf(buf, bufSize, "%lum", mins);
  }
}

// The IP is on row 1 so anyone can get back into /setup from the raw
// address even where the buzzy-xxxx.local name doesn't resolve (Windows
// without Bonjour).
void drawNetworkScreen() {
  char bars[6];
  int level = wifiSignalBars();
  for (int i = 0; i < 5; i++) bars[i] = (i < level) ? (char)0xFF : ' ';
  bars[5] = '\0';
  char uptime[8];
  formatUptime(uptime, sizeof(uptime));
  char rightBlock[11];
  snprintf(rightBlock, sizeof(rightBlock), "WIFI %s", bars);
  char row0[17];
  snprintf(row0, sizeof(row0), "%-6.6s%10s", uptime, rightBlock);
  char row1[17];
  snprintf(row1, sizeof(row1), "IP %s", WiFi.localIP().toString().c_str());
  showLines(row0, row1);
}

void draw() {
  // Extra screens only ever take a turn while there's an active session --
  // anything that needs attention (question) or isn't steady-state
  // (compacting/ended/idle) always shows its own dedicated screen instead,
  // so rotation can never hide something urgent behind "tokens" or "wifi".
  bool rotatable = strcmp(status, "working") == 0 || strcmp(status, "ready") == 0;
  if (!rotatable) currentScreen = 0;

  if (currentScreen > 0) {
    int idx = currentScreen - 1;
    if (screenTokensEnabled) {
      if (idx == 0) { drawTokensScreen(); return; }
      idx--;
    }
    if (screenNetworkEnabled) {
      if (idx == 0) { drawNetworkScreen(); return; }
      idx--;
    }
    currentScreen = 0; // settings changed mid-rotation -- fall back safely
  }

  char dot = lastPollOk ? '*' : 'x';

  const char *label = strlen(project) > 0 ? project : (strlen(model) > 0 ? model : "Buzzy " FIRMWARE_VERSION);
  char row0[17];
  snprintf(row0, sizeof(row0), "%-15.15s%c", label, dot);

  char row1[17];
  if (strcmp(status, "idle") == 0) {
    // Only reachable with watchProject set -- the bridge has no session
    // matching it right now (not started yet, or ended a while ago).
    snprintf(row1, sizeof(row1), "%-16.16s", idleLabel);
  } else if (strcmp(status, "question") == 0) {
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

// ---------- OTA updates ----------

// true if a > b, both "MAJOR.MINOR.PATCH". Missing/malformed fields parse
// as 0, so this degrades safely rather than crashing on an odd manifest.
void parseVersion(const char *v, int *maj, int *min, int *patch) {
  const char *p = v;
  parseUInt(&p, maj);
  if (*p == '.') p++;
  parseUInt(&p, min);
  if (*p == '.') p++;
  parseUInt(&p, patch);
}

bool versionGreater(const char *a, const char *b) {
  int aMaj = 0, aMin = 0, aPatch = 0, bMaj = 0, bMin = 0, bPatch = 0;
  parseVersion(a, &aMaj, &aMin, &aPatch);
  parseVersion(b, &bMaj, &bMin, &bPatch);
  if (aMaj != bMaj) return aMaj > bMaj;
  if (aMin != bMin) return aMin > bMin;
  return aPatch > bPatch;
}

// Downloads and flashes OTA_BIN_URL into the inactive app slot, showing
// progress on the LCD, then reboots into it on success. The poll task is
// suspended for the duration -- flash writes and a second concurrent
// WiFi/HTTP user on the other core is more risk than this rare, high-stakes
// operation needs. Leaves the CURRENT app slot untouched until Update.end()
// verifies the new image is complete and its size/CRC checks pass, so a
// failed download or a dropped connection just leaves the device running
// what it was already running -- worst case if a bad image somehow did
// pass those checks and failed to boot is the same USB reflash already
// needed to recover from any other bad flash.
void applyOtaUpdate(const char *newVersion) {
  if (pollTaskHandle) vTaskSuspend(pollTaskHandle);
  showLines("Actualizando...", newVersion);

  WiFiClientSecure client;
  client.setInsecure(); // no CA bundle carried -- see firmware/README.md
  HTTPClient http;
  if (!http.begin(client, OTA_BIN_URL)) {
    showLines("Error OTA", "sin conexion");
    delay(2000);
    if (pollTaskHandle) vTaskResume(pollTaskHandle);
    return;
  }
  http.setTimeout(15000);

  int code = http.GET();
  int contentLength = http.getSize();
  if (code != 200 || contentLength <= 0) {
    showLines("Error OTA", "descarga fallo");
    Serial.print("OTA: GET fallo, codigo=");
    Serial.println(code);
    delay(2000);
    http.end();
    if (pollTaskHandle) vTaskResume(pollTaskHandle);
    return;
  }

  if (!Update.begin(contentLength)) {
    showLines("Error OTA", "sin espacio?");
    delay(2000);
    http.end();
    if (pollTaskHandle) vTaskResume(pollTaskHandle);
    return;
  }

  WiFiClient *stream = http.getStreamPtr();
  size_t written = 0;
  uint8_t buf[1024];
  unsigned long lastDraw = 0;
  unsigned long lastByteAt = millis();
  while (written < (size_t)contentLength && http.connected()) {
    size_t avail = stream->available();
    if (avail == 0) {
      if (millis() - lastByteAt > 15000) break; // stalled connection
      delay(5);
      continue;
    }
    size_t toRead = avail > sizeof(buf) ? sizeof(buf) : avail;
    size_t n = stream->readBytes(buf, toRead);
    if (n == 0) continue;
    Update.write(buf, n);
    written += n;
    lastByteAt = millis();
    if (millis() - lastDraw > 400) {
      lastDraw = millis();
      char pct[17];
      snprintf(pct, sizeof(pct), "%d%%", (int)(100UL * written / contentLength));
      showLines("Actualizando...", pct);
    }
  }
  http.end();

  if (written != (size_t)contentLength || !Update.end(true)) {
    Update.abort();
    showLines("Error OTA", "escritura fallo");
    Serial.print("OTA: escritos ");
    Serial.print(written);
    Serial.print(" de ");
    Serial.println(contentLength);
    delay(2500);
    if (pollTaskHandle) vTaskResume(pollTaskHandle);
    return;
  }

  showLines("Actualizado", "reiniciando...");
  delay(1200);
  ESP.restart();
}

// Cheap (a few KB JSON GET), safe to call from loop() on a timer. Only
// applyOtaUpdate() -- triggered when a strictly newer version is found --
// is the heavy/blocking part.
void checkForOtaUpdate() {
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  if (!http.begin(client, OTA_MANIFEST_URL)) return;
  http.setTimeout(8000);

  int code = http.GET();
  if (code != 200) {
    http.end();
    return;
  }
  String payload = http.getString();
  http.end();

  JsonDocument doc;
  if (deserializeJson(doc, payload)) return;
  const char *remoteVersion = doc["version"] | "";
  if (strlen(remoteVersion) == 0) return;

  if (versionGreater(remoteVersion, FIRMWARE_VERSION)) {
    Serial.print("OTA: version nueva disponible ");
    Serial.println(remoteVersion);
    applyOtaUpdate(remoteVersion);
  } else {
    Serial.println("OTA: ya esta al dia.");
  }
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

  // 10-bit resolution because ledcWriteTone() (used by playMelody() below)
  // hardcodes 10-bit itself when it (re)configures the timer for each
  // note's frequency -- matching it here avoids a pointless first
  // reconfiguration on the very first note played.
  ledcAttach(BUZZER_PIN, 1000, 10);

  // BOOT held low at reset -> reopen /setup after connecting, even with
  // saved WiFi + bridge. Checked once, this early, before anything slow --
  // catches BOOT pressed right as/just after USB power lands, before the
  // LCD is even lit.
  pinMode(BOOT_BUTTON_PIN, INPUT_PULLUP);
  delay(20);
  forceSetup = (digitalRead(BOOT_BUTTON_PIN) == LOW);

  Wire.begin(LCD_SDA, LCD_SCL);
  uint8_t addr = detectLcdAddress();
  lcd = new LiquidCrystal_I2C(addr, 16, 2);
  lcd->init();
  lcd->backlight();

  // Second, VISIBLE chance: the check above requires holding BOOT blind,
  // before there's anything on screen, in a window timed to the second --
  // easy to miss by a fraction of a second (confirmed live: a press that
  // starts right as USB connects instead of right after it does nothing
  // but sit in the ROM bootloader -- see firmware/README.md's BOOT-button
  // note on /flash). This adds ~1.2s with the LCD already on and an
  // explicit prompt, so pressing "a bit late" still works.
  if (!forceSetup) {
    showLines("Manten BOOT", "p/reconfigurar");
    unsigned long bootWindowStart = millis();
    while (millis() - bootWindowStart < 1200) {
      if (digitalRead(BOOT_BUTTON_PIN) == LOW) {
        forceSetup = true;
        break;
      }
      delay(20);
    }
  }

  prefs.begin("claude-code-mon", false);
  String savedBridge = prefs.getString("bridge", "");
  savedBridge.toCharArray(bridgeUrl, sizeof(bridgeUrl));
  prefs.getString("token", authToken).toCharArray(authToken, sizeof(authToken));
  String s1 = prefs.getString("ssid", "");
  s1.toCharArray(savedSsid, sizeof(savedSsid));
  String s2 = prefs.getString("pass", "");
  s2.toCharArray(savedPassword, sizeof(savedPassword));
  prefs.getString("project", watchProject).toCharArray(watchProject, sizeof(watchProject));
  prefs.getString("workLbl", workingLabel).toCharArray(workingLabel, sizeof(workingLabel));
  prefs.getString("readyLbl", readyLabel).toCharArray(readyLabel, sizeof(readyLabel));
  prefs.getString("compLbl", compactingLabel).toCharArray(compactingLabel, sizeof(compactingLabel));
  prefs.getString("endLbl", endedLabel).toCharArray(endedLabel, sizeof(endedLabel));
  prefs.getString("qLbl", questionFallbackLabel).toCharArray(questionFallbackLabel, sizeof(questionFallbackLabel));
  prefs.getString("idleLbl", idleLabel).toCharArray(idleLabel, sizeof(idleLabel));
  prefs.getString("workMel", workingMelody).toCharArray(workingMelody, sizeof(workingMelody));
  prefs.getString("readyMel", readyMelody).toCharArray(readyMelody, sizeof(readyMelody));
  prefs.getString("qMel", questionMelody).toCharArray(questionMelody, sizeof(questionMelody));
  buzzerVolume = constrain(prefs.getInt("volume", buzzerVolume), 0, 100);
  prefs.getString("toolBash", toolBashLabel).toCharArray(toolBashLabel, sizeof(toolBashLabel));
  prefs.getString("toolRead", toolReadLabel).toCharArray(toolReadLabel, sizeof(toolReadLabel));
  prefs.getString("toolWrite", toolWriteLabel).toCharArray(toolWriteLabel, sizeof(toolWriteLabel));
  prefs.getString("toolEdit", toolEditLabel).toCharArray(toolEditLabel, sizeof(toolEditLabel));
  prefs.getString("toolAsk", toolAskLabel).toCharArray(toolAskLabel, sizeof(toolAskLabel));
  screenTokensEnabled = prefs.getBool("scrTok", false);
  screenNetworkEnabled = prefs.getBool("scrNet", false);

  bool connected = tryReconnectSavedWifi();
  if (!connected) {
    runFirstTimeSetup();
  } else if (forceSetup) {
    startConfigServer();
    // The .local name needs Bonjour installed to resolve on Windows (Mac
    // and most Linux desktops have the equivalent built in) -- show the
    // raw IP right after it so a Windows user without Bonjour still has a
    // way in, instead of being stuck with an address that won't resolve.
    showLines("RECONFIGURAR", mdnsAddressLine());
    delay(2500);
    showLines("RECONFIGURAR", WiFi.localIP().toString().c_str());
    delay(2500);
  }

  if (strlen(bridgeUrl) == 0) {
    // Connected but never got a Bridge URL (e.g. config page closed early)
    // -- keep it reachable so it can be finished later without a reflash.
    startConfigServer();
  }

  showLines("BUZZY", "conectando...");
  delay(500);

  pollMutex = xSemaphoreCreateMutex();
  pollOnce();          // synchronous first fetch, so the LCD isn't blank
  applyPolledStatus();  // until pollTask's first cycle completes
  xTaskCreatePinnedToCore(pollTaskFn, "pollTask", 8192, nullptr, 1, &pollTaskHandle, 0);

  // This boot reached steady state (WiFi + poll task both up) -- tell the
  // bootloader this app slot is good, so it doesn't roll back to the
  // previous one on the next reset. Only matters after an OTA update; a
  // no-op the rest of the time.
  esp_ota_mark_app_valid_cancel_rollback();
}

void loop() {
  improvSerial.handleSerial();
  if (configServerRunning) configServer.handleClient();

  ensureWifi();
  ensureMDNS();

  if (pollDirty) {
    applyPolledStatus();
  }

  static unsigned long lastScreenRotate = 0;
  unsigned long now = millis();
  if ((screenTokensEnabled || screenNetworkEnabled) &&
      (strcmp(status, "working") == 0 || strcmp(status, "ready") == 0) &&
      now - lastScreenRotate >= SCREEN_ROTATE_MS) {
    lastScreenRotate = now;
    advanceScreen();
    draw();
  }

  static unsigned long lastOtaCheck = 0;
  if (lastOtaCheck == 0) {
    // First check waits OTA_INITIAL_CHECK_DELAY_MS past boot rather than
    // firing at millis()==(something small), so it can't land inside the
    // fresh-boot Improv/portal windows above.
    if (now >= OTA_INITIAL_CHECK_DELAY_MS) {
      lastOtaCheck = now;
      checkForOtaUpdate();
    }
  } else if (now - lastOtaCheck >= OTA_CHECK_INTERVAL_MS) {
    lastOtaCheck = now;
    checkForOtaUpdate();
  }

  delay(20);
}
