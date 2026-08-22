// Claude Session Monitor — ESP32-C3 Super Mini + SSD1306 OLED (128x64, I2C)
//
// Nothing is hardcoded: on first boot (or after a config reset) the device
// opens its own WiFi access point with a captive setup portal. Whoever is
// setting it up connects with a phone, picks their WiFi network, and enters
// the URL of *their own* deployment of this repo's web app plus their own
// claude.ai sessionKey + Org ID (see the root README's "Deploy to Vercel"
// section and firmware/README.md § claude.ai credentials). All three are
// then stored on-device and reused on every future boot — no
// recompiling/reflashing per person.
//
// IMPORTANT: this reads claude.ai's own internal, undocumented usage
// endpoint (not the official Anthropic API) via the backend proxy. It can
// change or be blocked without notice — see firmware/README.md.
//
// Draws the same layout as the web demo's OLED skin: % of the rolling
// 5-hour claude.ai session window, % of the 7-day window, and a reset
// countdown. See firmware/README.md for wiring.

#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiManager.h>
#include <Wire.h>
#include <time.h>

#ifndef BOARD_HAS_OLED_SDA
#define BOARD_HAS_OLED_SDA 8
#endif
#ifndef BOARD_HAS_OLED_SCL
#define BOARD_HAS_OLED_SCL 9
#endif

static const int OLED_SDA = BOARD_HAS_OLED_SDA;
static const int OLED_SCL = BOARD_HAS_OLED_SCL;
static const int SCREEN_WIDTH = 128;
static const int SCREEN_HEIGHT = 64;
static const uint8_t OLED_I2C_ADDRESS = 0x3C;
static const char *SETUP_AP_NAME = "ClaudeMonitor-Setup";

// How often the device polls claude.ai's (unofficial) usage endpoint
// through the backend proxy. Keep this conservative — it's not our
// endpoint, and hammering it risks getting the IP flagged.
static const unsigned long POLL_INTERVAL_MS = 30000;

Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
Preferences prefs;

char backendUrl[128] = "";
char sessionKey[220] = "";
char orgId[48] = "";
int fiveHourPercent = 0;
int sevenDayPercent = 0;
long resetEpoch = 0;
bool lastPollOk = false;
bool inMockMode = false;
unsigned int turn = 0;

void drawStatus(const char *line1, const char *line2 = "") {
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 24);
  display.println(line1);
  display.println(line2);
  display.display();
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

// Parses "2026-08-22T18:20:03Z"-style RFC 3339 UTC timestamps, which is
// the format claude.ai sends in resetsAt fields.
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

// Runs the WiFi + credentials captive portal. Shown automatically the
// first time (no saved WiFi credentials yet), or any time the saved WiFi
// fails to connect. Returns once WiFi is up and all three fields are set.
void runSetupPortal() {
  drawStatus("SETUP MODE", SETUP_AP_NAME);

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
  wm.setConfigPortalTimeout(300); // give up after 5 min and retry later

  bool connected = wm.autoConnect(SETUP_AP_NAME);
  if (!connected) {
    drawStatus("Setup timed out", "retrying...");
    delay(2000);
    return; // caller retries; nothing persisted yet
  }

  strncpy(backendUrl, backendParam.getValue(), sizeof(backendUrl) - 1);
  strncpy(sessionKey, sessionKeyParam.getValue(), sizeof(sessionKey) - 1);
  strncpy(orgId, orgIdParam.getValue(), sizeof(orgId) - 1);
  prefs.putString("backend", backendUrl);
  prefs.putString("sessionKey", sessionKey);
  prefs.putString("orgId", orgId);

  drawStatus("WiFi OK", WiFi.localIP().toString().c_str());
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
}

void drawSession() {
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  // Header
  display.setTextSize(1);
  display.setCursor(0, 0);
  display.print("CLAUDE.AI");
  display.fillCircle(124, 3, 2, lastPollOk ? SSD1306_WHITE : SSD1306_BLACK);
  if (!lastPollOk) display.drawCircle(124, 3, 2, SSD1306_WHITE);

  // 5-hour session window — the big number
  display.setCursor(0, 12);
  display.print("SESION (5H)");
  display.setTextSize(2);
  display.setCursor(0, 22);
  display.print(fiveHourPercent);
  display.print("%");

  // 7-day window bar
  display.setTextSize(1);
  display.setCursor(0, 40);
  display.print("7 DIAS ");
  display.print(sevenDayPercent);
  display.print("%");
  display.drawRect(0, 48, 128, 8, SSD1306_WHITE);
  int fillW = (int)((SCREEN_WIDTH - 4) * (sevenDayPercent / 100.0));
  display.fillRect(2, 50, fillW, 4, SSD1306_WHITE);

  // Footer: mode and reset countdown
  display.setCursor(0, 58);
  display.print(inMockMode ? "DEMO" : "LIVE");

  display.setCursor(70, 58);
  if (resetEpoch > 0) {
    long remaining = resetEpoch - time(nullptr);
    if (remaining < 0) remaining = 0;
    char buf[8];
    snprintf(buf, sizeof(buf), "%02ld:%02ld", remaining / 60, remaining % 60);
    display.print(buf);
  } else {
    display.print("--:--");
  }

  display.display();
}

void setup() {
  Serial.begin(115200);
  Wire.begin(OLED_SDA, OLED_SCL);

  if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_I2C_ADDRESS)) {
    Serial.println("SSD1306 init failed");
    for (;;) delay(1000);
  }
  display.setRotation(0);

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
