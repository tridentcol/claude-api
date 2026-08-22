// Claude Session Monitor — 16x2 LCD variant (Arduino IDE build)
// ESP32 DevKit (classic 30-pin board, CH340 USB-serial) + generic HD44780
// "1602" LCD over an I2C (PCF8574) backpack + active buzzer.
//
// This is an Arduino-IDE-friendly copy of firmware/lcd1602-esp32c3/src/main.cpp
// with the pin defaults pre-set for the classic ESP32 DevKit board, since
// Arduino IDE doesn't apply PlatformIO's build_flags. If you switch back to
// PlatformIO, use src/main.cpp instead (it's the source of truth).
//
// Nothing is hardcoded: on first boot (or after a config reset) the device
// opens its own WiFi access point with a captive setup portal. Whoever is
// setting it up connects with a phone, picks their WiFi network, and enters
// the URL of *their own* deployment of this repo's web app plus their own
// claude.ai sessionKey + Org ID (see the root README and firmware/README.md
// § claude.ai credentials). All three are then stored on-device and reused
// on every future boot — no recompiling/reflashing per person.
//
// IMPORTANT: this reads claude.ai's own internal, undocumented usage
// endpoint (not the official Anthropic API) via the backend proxy. It can
// change or be blocked without notice — see firmware/README.md.
//
// Row 0: "5H <percent>" of the rolling 5-hour claude.ai session window, +
//        a 1-char status indicator (* live, D demo/mock backend, x last
//        poll failed).
// Row 1: a 10-cell *analog* bar (5 fill levels per cell via custom
//        characters — 50 steps of resolution, not just 10 on/off blocks)
//        + percent of the 7-day window consumed, e.g. "[▉▉▉▍      ] 62%".
// Beeps the buzzer once when the 5-hour window first crosses 80%. Plays a
// short sweep animation once, right after WiFi connects, purely for flair.
//
// Wiring (ESP32 DevKit 30-pin): LCD SDA->GPIO21, SCL->GPIO22, VCC->5V,
// GND->GND. Buzzer +->GPIO13, -->GND. See firmware/README.md for details.
//
// Required libraries (Arduino IDE > Library Manager): "LiquidCrystal I2C"
// by Marco Schwartz, "ArduinoJson" by Benoit Blanchon, "WiFiManager" by
// tzapu. Board package: "esp32 by Espressif Systems" (Boards Manager),
// board "ESP32 Dev Module".

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <LiquidCrystal_I2C.h>
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiManager.h>
#include <Wire.h>
#include <time.h>

// Classic ESP32 DevKit (30-pin) pins — change here if you're on a
// different board.
#define LCD_SDA 21
#define LCD_SCL 22
#define BUZZER_PIN 13

static const unsigned long POLL_INTERVAL_MS = 30000;
static const int ALERT_THRESHOLD_PERCENT = 80;
static const char *SETUP_AP_NAME = "ClaudeMonitor-Setup";

LiquidCrystal_I2C *lcd = nullptr;
Preferences prefs;

char backendUrl[128] = "";
char sessionKey[220] = "";
char orgId[48] = "";
int fiveHourPercent = 0;
int sevenDayPercent = 0;
long resetEpoch = 0; // 0 = unknown
bool lastPollOk = false;
bool inMockMode = false;
bool alerted = false;
unsigned int turn = 0;

void beep(unsigned int durationMs) {
  digitalWrite(BUZZER_PIN, HIGH);
  delay(durationMs);
  digitalWrite(BUZZER_PIN, LOW);
}

// Most "1602 I2C" backpacks ack at 0x27 (PCF8574) or 0x3F (PCF8574A).
// Scanning avoids a silent blank screen when a unit ships at the other one.
uint8_t detectLcdAddress() {
  const uint8_t candidates[] = {0x27, 0x3F, 0x20, 0x38};
  for (uint8_t addr : candidates) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) return addr;
  }
  return 0x27;
}

// Days-from-civil-date epoch conversion (Howard Hinnant's algorithm, UTC
// only). The Arduino-ESP32 toolchain's libc doesn't provide `timegm`.
long utcTimegm(struct tm *tmVal) {
  int y = tmVal->tm_year + 1900;
  int m = tmVal->tm_mon + 1;
  int d = tmVal->tm_mday;
  y -= m <= 2;
  long era = (y >= 0 ? y : y - 399) / 400;
  unsigned yoe = (unsigned)(y - era * 400);
  unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
  unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  long days = era * 146097 + (long)doe - 719468;
  return days * 86400L + tmVal->tm_hour * 3600L + tmVal->tm_min * 60L +
         tmVal->tm_sec;
}

long parseIso8601Utc(const char *s) {
  struct tm tmVal = {};
  int y, mo, d, h, mi, se;
  if (sscanf(s, "%d-%d-%dT%d:%d:%d", &y, &mo, &d, &h, &mi, &se) != 6) {
    return 0;
  }
  tmVal.tm_year = y - 1900;
  tmVal.tm_mon = mo - 1;
  tmVal.tm_mday = d;
  tmVal.tm_hour = h;
  tmVal.tm_min = mi;
  tmVal.tm_sec = se;
  return utcTimegm(&tmVal);
}

// Writes a 10-cell analog bar at the LCD's current cursor position. `units`
// is 0..50 (5 sub-levels per cell, custom chars 0-4 created in setup()).
void writeBar(int units) {
  if (units < 0) units = 0;
  if (units > 50) units = 50;
  for (int i = 0; i < 10; i++) {
    int cellUnits = units - i * 5;
    if (cellUnits <= 0) {
      lcd->write((uint8_t)' ');
    } else if (cellUnits >= 5) {
      lcd->write((uint8_t)0);
    } else {
      lcd->write((uint8_t)cellUnits);
    }
  }
}

void showLines(const String &line1, const String &line2) {
  lcd->clear();
  lcd->setCursor(0, 0);
  lcd->print(line1);
  lcd->setCursor(0, 1);
  lcd->print(line2);
}

void runSetupPortal() {
  showLines("SETUP MODE", SETUP_AP_NAME);

  WiFiManagerParameter backendParam("backend", "Backend URL (Vercel)",
                                     backendUrl, sizeof(backendUrl) - 1);
  WiFiManagerParameter sessionKeyParam(
      "sessionkey", "claude.ai sessionKey", sessionKey,
      sizeof(sessionKey) - 1);
  WiFiManagerParameter orgIdParam("orgid", "claude.ai Org ID", orgId,
                                   sizeof(orgId) - 1);

  WiFiManager wm;
  wm.addParameter(&backendParam);
  wm.addParameter(&sessionKeyParam);
  wm.addParameter(&orgIdParam);
  wm.setConfigPortalTimeout(300);

  bool connected = wm.autoConnect(SETUP_AP_NAME);
  if (!connected) {
    showLines("Setup timed out", "retrying...");
    delay(2000);
    return;
  }

  strncpy(backendUrl, backendParam.getValue(), sizeof(backendUrl) - 1);
  strncpy(sessionKey, sessionKeyParam.getValue(), sizeof(sessionKey) - 1);
  strncpy(orgId, orgIdParam.getValue(), sizeof(orgId) - 1);
  prefs.putString("backend", backendUrl);
  prefs.putString("sessionKey", sessionKey);
  prefs.putString("orgId", orgId);

  showLines("WiFi OK", WiFi.localIP().toString());
  configTime(0, 0, "pool.ntp.org", "time.nist.gov");
  delay(800);
}

void pollSession() {
  if (WiFi.status() != WL_CONNECTED || strlen(backendUrl) == 0) return;

  HTTPClient http;
  http.begin(String(backendUrl) + "/api/session");
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(15000);

  JsonDocument reqDoc;
  reqDoc["sessionKey"] = sessionKey;
  reqDoc["orgId"] = orgId;
  reqDoc["turn"] = turn;
  String body;
  serializeJson(reqDoc, body);

  int status = http.POST(body);
  if (status != 200) {
    lastPollOk = false;
    http.end();
    return;
  }

  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, http.getStream());
  http.end();
  if (err) {
    lastPollOk = false;
    return;
  }

  turn++;
  lastPollOk = true;
  inMockMode = String(doc["mode"] | "live") == "mock";

  fiveHourPercent = doc["fiveHour"]["utilization"] | 0;
  sevenDayPercent = doc["sevenDay"]["utilization"] | 0;

  const char *resetStr = doc["fiveHour"]["resetsAt"] | nullptr;
  resetEpoch = resetStr ? parseIso8601Utc(resetStr) : 0;

  if (fiveHourPercent >= ALERT_THRESHOLD_PERCENT) {
    if (!alerted) {
      beep(300);
      alerted = true;
    }
  } else {
    alerted = false;
  }
}

void drawSession() {
  char statusChar = lastPollOk ? (inMockMode ? 'D' : '*') : 'x';

  char pct5h[6];
  snprintf(pct5h, sizeof(pct5h), "%d%%", fiveHourPercent);
  String pct5hStr = String(pct5h);
  while (pct5hStr.length() < 11) pct5hStr += ' ';
  String row0 = "5H " + pct5hStr + statusChar;

  int subUnits = (int)(50.0 * sevenDayPercent / 100.0 + 0.5);
  char pct[6];
  snprintf(pct, sizeof(pct), "%3d%%", sevenDayPercent);

  lcd->clear();
  lcd->setCursor(0, 0);
  lcd->print(row0);

  // Bar written byte-by-byte (not via String) so the embedded 0x00-0x04
  // bytes that select the custom fill-level glyphs (see setup()) reach the
  // LCD untouched instead of risking truncation inside String's buffer.
  lcd->setCursor(0, 1);
  lcd->write((uint8_t)'[');
  writeBar(subUnits);
  lcd->write((uint8_t)']');
  lcd->print(pct);
}

// Purely cosmetic: sweeps the bar from empty to full once, right after
// WiFi connects, before the first real reading comes in.
void playBootAnimation() {
  lcd->clear();
  lcd->setCursor(0, 0);
  lcd->print("CLAUDE MONITOR");
  lcd->setCursor(0, 1);
  lcd->print("[          ]");
  for (int units = 0; units <= 50; units += 2) {
    lcd->setCursor(1, 1);
    writeBar(units);
    delay(25);
  }
  delay(300);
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

  // 5 vertical fill levels per bar cell (1/5 through 5/5 columns lit),
  // slots 0-4 — the classic HD44780 "analog bar graph" trick.
  uint8_t level5[8] = {0x1F, 0x1F, 0x1F, 0x1F, 0x1F, 0x1F, 0x1F, 0x1F};
  uint8_t level1[8] = {0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x10};
  uint8_t level2[8] = {0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18, 0x18};
  uint8_t level3[8] = {0x1C, 0x1C, 0x1C, 0x1C, 0x1C, 0x1C, 0x1C, 0x1C};
  uint8_t level4[8] = {0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E, 0x1E};
  lcd->createChar(0, level5);
  lcd->createChar(1, level1);
  lcd->createChar(2, level2);
  lcd->createChar(3, level3);
  lcd->createChar(4, level4);

  prefs.begin("claude-mon", false);
  String savedBackend = prefs.getString("backend", "");
  savedBackend.toCharArray(backendUrl, sizeof(backendUrl));
  String savedKey = prefs.getString("sessionKey", "");
  savedKey.toCharArray(sessionKey, sizeof(sessionKey));
  String savedOrg = prefs.getString("orgId", "");
  savedOrg.toCharArray(orgId, sizeof(orgId));

  while (WiFi.status() != WL_CONNECTED || strlen(backendUrl) == 0 ||
         strlen(sessionKey) == 0 || strlen(orgId) == 0) {
    runSetupPortal();
  }

  playBootAnimation();
  pollSession();
  drawSession();
}

void loop() {
  static unsigned long lastPoll = 0;
  unsigned long now = millis();

  if (now - lastPoll >= POLL_INTERVAL_MS) {
    lastPoll = now;
    if (WiFi.status() != WL_CONNECTED) {
      runSetupPortal();
    }
    pollSession();
    drawSession();
  }

  delay(50);
}
