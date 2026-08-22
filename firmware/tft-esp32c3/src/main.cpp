// Claude Session Monitor — TFT variant
// ESP32-C3 Super Mini + ST7789 1.3" IPS TFT (240x240, SPI) + active buzzer
// module + 2 tactile buttons (REFRESH / MODE).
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
// change or be blocked without notice — see ../README.md.
//
// Mirrors the "TFT" skin from the web demo: a big percent for the rolling
// 5-hour claude.ai session window, a color-coded 7-day progress bar, and a
// reset countdown. MODE button toggles which window is the big number.
// Beeps once when the 5-hour window crosses 80%. See ../README.md for
// wiring.

#include <Adafruit_GFX.h>
#include <Adafruit_ST7789.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <SPI.h>
#include <WiFi.h>
#include <WiFiManager.h>
#include <time.h>

static const int SCREEN_W = 240;
static const int SCREEN_H = 240;
static const unsigned long POLL_INTERVAL_MS = 30000;
static const unsigned long DEBOUNCE_MS = 250;
static const int ALERT_THRESHOLD_PERCENT = 80;
static const char *SETUP_AP_NAME = "ClaudeMonitor-Setup";

enum DisplayMode { MODE_FIVE_HOUR, MODE_SEVEN_DAY };

Adafruit_ST7789 tft(TFT_CS, TFT_DC, TFT_RST);
Preferences prefs;

char backendUrl[128] = "";
char sessionKey[220] = "";
char orgId[48] = "";
int fiveHourPercent = 0;
int sevenDayPercent = 0;
long resetEpoch = 0;
bool lastPollOk = false;
bool inMockMode = false;
bool alerted = false;
unsigned int turn = 0;
DisplayMode mode = MODE_FIVE_HOUR;

unsigned long lastRefreshPress = 0;
unsigned long lastModePress = 0;

void beep(unsigned int durationMs) {
  digitalWrite(BUZZER_PIN, HIGH);
  delay(durationMs);
  digitalWrite(BUZZER_PIN, LOW);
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

uint16_t barColor(int percent) {
  if (percent < 60) return tft.color565(0x34, 0xd3, 0x99);   // green
  if (percent < 85) return tft.color565(0xfb, 0xbf, 0x24);   // amber
  return tft.color565(0xf8, 0x71, 0x71);                     // red
}

void drawStatus(const char *line1, const char *line2 = "") {
  tft.fillScreen(ST77XX_BLACK);
  tft.setTextColor(ST77XX_WHITE);
  tft.setTextSize(2);
  tft.setCursor(10, 100);
  tft.println(line1);
  tft.setTextSize(1);
  tft.setCursor(10, 130);
  tft.println(line2);
}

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
  wm.setConfigPortalTimeout(300);

  bool connected = wm.autoConnect(SETUP_AP_NAME);
  if (!connected) {
    drawStatus("Setup timed out", "retrying...");
    delay(2000);
    return;
  }

  strncpy(backendUrl, backendParam.getValue(), sizeof(backendUrl) - 1);
  strncpy(sessionKey, sessionKeyParam.getValue(), sizeof(sessionKey) - 1);
  strncpy(orgId, orgIdParam.getValue(), sizeof(orgId) - 1);
  prefs.putString("backend", backendUrl);
  prefs.putString("sessionKey", sessionKey);
  prefs.putString("orgId", orgId);

  drawStatus("WiFi OK", WiFi.localIP().toString().c_str());
  configTime(0, 0, "pool.ntp.org", "time.nist.gov");
  delay(600);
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
  tft.fillScreen(tft.color565(0x0b, 0x11, 0x20));
  tft.setTextColor(ST77XX_WHITE);

  tft.setTextSize(1);
  tft.setCursor(10, 12);
  tft.print("CLAUDE.AI");
  tft.fillCircle(224, 15, 4,
                 lastPollOk ? tft.color565(0x34, 0xd3, 0x99)
                            : tft.color565(0x64, 0x64, 0x64));

  tft.setCursor(10, 30);
  tft.setTextColor(tft.color565(0x94, 0xa3, 0xb8));
  tft.print(inMockMode ? "modo demo" : "sesion en vivo");

  if (mode == MODE_FIVE_HOUR) {
    tft.setTextColor(ST77XX_WHITE);
    tft.setTextSize(6);
    tft.setCursor(50, 85);
    tft.print(fiveHourPercent);
    tft.print("%");
    tft.setTextSize(1);
    tft.setTextColor(tft.color565(0x94, 0xa3, 0xb8));
    tft.setCursor(35, 140);
    tft.print("consumido, ventana 5h");
  } else {
    tft.setTextColor(ST77XX_WHITE);
    tft.setTextSize(6);
    tft.setCursor(50, 85);
    tft.print(sevenDayPercent);
    tft.print("%");
    tft.setTextSize(1);
    tft.setTextColor(tft.color565(0x94, 0xa3, 0xb8));
    tft.setCursor(60, 140);
    tft.print("consumido, 7 dias");
  }

  tft.setTextSize(1);
  tft.setTextColor(tft.color565(0x94, 0xa3, 0xb8));
  tft.setCursor(10, 175);
  tft.print("7 dias");
  tft.setCursor(190, 175);
  tft.setTextColor(barColor(sevenDayPercent));
  tft.print(sevenDayPercent);
  tft.print("%");

  tft.drawRoundRect(10, 188, 220, 12, 6, tft.color565(0x33, 0x41, 0x55));
  int fillW = (int)(216 * (sevenDayPercent / 100.0));
  if (fillW > 0) {
    tft.fillRoundRect(12, 190, fillW, 8, 4, barColor(sevenDayPercent));
  }

  tft.setTextColor(tft.color565(0x64, 0x74, 0x8b));
  tft.setCursor(10, 212);
  tft.print(inMockMode ? "demo" : "live");

  tft.setCursor(160, 212);
  if (resetEpoch > 0) {
    long remaining = resetEpoch - time(nullptr);
    if (remaining < 0) remaining = 0;
    char buf[16];
    snprintf(buf, sizeof(buf), "reset %02ld:%02ld", remaining / 60,
             remaining % 60);
    tft.print(buf);
  } else {
    tft.print("reset --:--");
  }
}

bool pressed(int pin, unsigned long &lastPress) {
  if (digitalRead(pin) == LOW && millis() - lastPress > DEBOUNCE_MS) {
    lastPress = millis();
    return true;
  }
  return false;
}

void setup() {
  Serial.begin(115200);

  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);
  pinMode(BUTTON_REFRESH_PIN, INPUT_PULLUP);
  pinMode(BUTTON_MODE_PIN, INPUT_PULLUP);

  SPI.begin(TFT_SCLK, -1 /* MISO unused */, TFT_MOSI, TFT_CS);
  tft.init(SCREEN_W, SCREEN_H);
  tft.setRotation(0);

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
  bool needsRedraw = false;

  if (pressed(BUTTON_REFRESH_PIN, lastRefreshPress)) {
    lastPoll = 0; // forces an immediate poll below
  }
  if (pressed(BUTTON_MODE_PIN, lastModePress)) {
    mode = (mode == MODE_FIVE_HOUR) ? MODE_SEVEN_DAY : MODE_FIVE_HOUR;
    needsRedraw = true;
  }

  if (now - lastPoll >= POLL_INTERVAL_MS || lastPoll == 0) {
    lastPoll = now;
    if (WiFi.status() != WL_CONNECTED) runSetupPortal();
    pollSession();
    needsRedraw = true;
  }

  if (needsRedraw) drawSession();
  delay(30);
}
