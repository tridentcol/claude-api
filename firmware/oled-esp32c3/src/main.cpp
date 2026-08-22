// Claude Session Monitor — ESP32-C3 Super Mini + SSD1306 OLED (128x64, I2C)
//
// Nothing is hardcoded: on first boot (or after a config reset) the device
// opens its own WiFi access point with a captive setup portal. Whoever is
// setting it up connects with a phone, picks their WiFi network, and enters
// the URL of *their own* deployment of this repo's web app (see the root
// README's "Deploy to Vercel" section). Both are then stored on-device and
// reused on every future boot — no recompiling/reflashing per person.
//
// Draws the same layout as the web demo's OLED skin: session token count,
// % of the Claude API rate-limit window consumed, and a reset countdown.
// See firmware/README.md for wiring.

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

// How often the device calls Claude to refresh the numbers. Each poll is
// one real, small (max_tokens ~16) API request — keep this conservative,
// it is real spend, not free telemetry.
static const unsigned long POLL_INTERVAL_MS = 30000;

Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
Preferences prefs;

char backendUrl[128] = "";
unsigned long sessionTokens = 0;
int ratePercent = 0;
int reqPercent = 0;
long resetEpoch = 0; // 0 = unknown
bool lastPollOk = false;
bool inMockMode = false;
String modelLabel = "----";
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
// the format Anthropic sends in anthropic-ratelimit-*-reset headers.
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

String shortModel(const String &model) {
  if (model.indexOf("opus") >= 0) return "OPUS 5";
  if (model.indexOf("sonnet") >= 0) return "SONNET 5";
  if (model.indexOf("haiku") >= 0) return "HAIKU 4.5";
  if (model.indexOf("fable") >= 0) return "FABLE 5";
  return model;
}

// Runs the WiFi + backend-URL captive portal. Shown automatically the
// first time (no saved WiFi credentials yet), or any time the saved WiFi
// fails to connect. Returns once WiFi is up and `backendUrl` is populated.
void runSetupPortal() {
  drawStatus("SETUP MODE", SETUP_AP_NAME);

  WiFiManagerParameter backendParam("backend", "Backend URL (Vercel)",
                                     backendUrl, sizeof(backendUrl) - 1);
  WiFiManager wm;
  wm.addParameter(&backendParam);
  wm.setConfigPortalTimeout(300); // give up after 5 min and retry later

  bool connected = wm.autoConnect(SETUP_AP_NAME);
  if (!connected) {
    drawStatus("Setup timed out", "retrying...");
    delay(2000);
    return; // caller retries; nothing persisted yet
  }

  strncpy(backendUrl, backendParam.getValue(), sizeof(backendUrl) - 1);
  prefs.putString("backend", backendUrl);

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
  reqDoc["message"] = "ok";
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
  modelLabel = shortModel(String((const char *)(doc["model"] | "")));

  unsigned long inTok = doc["usage"]["inputTokens"] | 0;
  unsigned long outTok = doc["usage"]["outputTokens"] | 0;
  unsigned long cacheCreate = doc["usage"]["cacheCreationInputTokens"] | 0;
  unsigned long cacheRead = doc["usage"]["cacheReadInputTokens"] | 0;
  sessionTokens += inTok + outTok + cacheCreate + cacheRead;

  ratePercent = doc["rateLimits"]["tokens"]["percentUsed"] | 0;
  reqPercent = doc["rateLimits"]["requests"]["percentUsed"] | 0;

  const char *resetStr = doc["rateLimits"]["tokens"]["reset"] | nullptr;
  resetEpoch = resetStr ? parseIso8601Utc(resetStr) : 0;
}

void drawSession() {
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);

  // Header
  display.setTextSize(1);
  display.setCursor(0, 0);
  display.print("CLAUDE ");
  display.print(modelLabel);
  display.fillCircle(124, 3, 2, lastPollOk ? SSD1306_WHITE : SSD1306_BLACK);
  if (!lastPollOk) display.drawCircle(124, 3, 2, SSD1306_WHITE);

  // Session token count
  display.setCursor(0, 12);
  display.print("SESSION TOKENS");
  display.setTextSize(2);
  display.setCursor(0, 22);
  display.print(sessionTokens);

  // Rate limit bar
  display.setTextSize(1);
  display.setCursor(0, 40);
  display.print("RATE LIMIT ");
  display.print(ratePercent);
  display.print("%");
  display.drawRect(0, 48, 128, 8, SSD1306_WHITE);
  int fillW = (int)((SCREEN_WIDTH - 4) * (ratePercent / 100.0));
  display.fillRect(2, 50, fillW, 4, SSD1306_WHITE);

  // Footer: requests % and reset countdown
  display.setCursor(0, 58);
  display.print("REQ ");
  display.print(reqPercent);
  display.print("%");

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

  if (inMockMode) {
    display.setCursor(88, 12);
    display.print("DEMO");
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
  String saved = prefs.getString("backend", "");
  saved.toCharArray(backendUrl, sizeof(backendUrl));

  while (WiFi.status() != WL_CONNECTED || strlen(backendUrl) == 0) {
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
