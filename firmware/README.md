# Firmware — Claude Session Monitor

Two different monitors live here, each with its own data source and its
own firmware:

| | Buzzy (Claude Code Terminal Monitor) | claude.ai Usage Monitor |
|---|---|---|
| Shows | Live terminal status: working/ready/needs-you, project, model, running tool, custom sounds | claude.ai's 5-hour/7-day session window usage % |
| Data source | Your own Mac, over your LAN (a local bridge — see below) | claude.ai's internal usage endpoint, via the deployed web app |
| Credentials needed | None | Your claude.ai `sessionKey` + Org ID |
| Sketch | `lcd1602-esp32c3/arduino-ide/ClaudeCodeMonitorLCD/` | `lcd1602-esp32c3/src/main.cpp`, `oled-esp32c3/`, `tft-esp32c3/` (PlatformIO) |
| Easiest setup | [Flash from your browser](#buzzy--easiest-setup) + the [Claude Code plugin](../claude-code-monitor-plugin/) | See [claude.ai credentials](#claudeai-credentials) below |

## Buzzy — easiest setup

No Arduino IDE, no manual `~/.claude/settings.json` editing:

1. **Flash the firmware from your browser** — no software to install. Open
   your deployed web app's `/flash` page (Chrome or Edge on desktop; Web
   Serial isn't available on Safari or mobile — including all iOS browsers,
   which are all WebKit-based regardless of what they're called), connect
   the ESP32 by USB, click **Connect**. The bill of materials and wiring
   are the same as the LCD 16×2 variant below.
2. **Install the bridge as a Claude Code plugin** on the Mac that runs
   Claude Code — see [`claude-code-monitor-plugin/README.md`](../claude-code-monitor-plugin/README.md):
   ```
   /plugin marketplace add tridentcol/claude-api
   /plugin install claude-code-monitor@claude-api
   ```
   This starts a local bridge server (port 4317) automatically and wires
   every hook it needs — nothing to hand-edit. (Prefer running the repo's
   own `npm run dev` instead? The device works the same way against
   `http://<your-mac-ip>:3000` — see `src/app/api/hook/route.ts`.)
3. **The same browser tab configures WiFi and everything else**, all over
   the USB cable (the [Improv Wi-Fi](https://www.improv-wifi.com/) protocol)
   — no phone, no separate access point. It scans for nearby networks, lets
   you pick screen messages and buzzer sounds from presets (or write your
   own), and auto-detects the Bridge URL from whichever bridge is running
   locally. There used to be a phone-based WiFi captive-portal fallback if
   USB pairing failed; it was removed (2026-08-24) after confirming it was
   a completely open access point with zero authentication on its own
   config page — a real way for anyone on the same WiFi to steal the
   bridge token below. If USB pairing doesn't succeed, the device just
   waits indefinitely and you retry `/flash`.

Prefer building from source in Arduino IDE instead of the browser flasher?
Open `lcd1602-esp32c3/arduino-ide/ClaudeCodeMonitorLCD/ClaudeCodeMonitorLCD.ino`
directly — same code the browser flasher's binary is built from.

### Reconfiguring later (new WiFi, new Mac, new messages/sounds)

Once WiFi + Bridge URL are saved, the onboard config page (`/setup`) is
normally closed. To reopen it: plug in the USB cable with your hands off
any button, then — as soon as it's connected, not before — press and hold
**BOOT** for about 3 seconds (holding it *during* the reset itself puts the
ESP32's ROM in flashing mode instead, and the sketch never runs at all).
The screen shows an mDNS address like `buzzy-xxxx.local`, then its raw IP
right after (a couple seconds each) before returning to normal status —
open whichever one resolves for you at the `/setup` path (Windows needs
Bonjour installed to use the `.local` name; macOS/iOS/Linux resolve it out
of the box, but the IP always works as a fallback). It'll ask for a
username and password — any username, and the password is the bridge
token: run `cat ~/.claude/claude-code-monitor-token` on the Mac running
the bridge (or reveal it from `/flash`'s troubleshooting section).

### Bridge authentication

Both bridge implementations (the plugin's `bridge-server.js` and
`src/app/api/hook/route.ts`) require a bearer token on every
`GET`/`POST /api/hook` — otherwise anyone on the same LAN could read live
Claude Code activity (current tool, file paths, commands) or inject fake
status. The token is a random 48-hex-character value, generated
automatically on first use into `~/.claude/claude-code-monitor-token`, and
the `/flash` wizard picks it up on its own during pairing — nothing to
type. The device's own `/setup`/`/save`/`/preview-sound`/`/ota-check`
endpoints require the same token as an HTTP Basic Auth password once one
is saved, so it can't just be read back out of that page by anyone who
finds the device's IP.

### OTA updates

The board's partition table has two OTA app slots, so firmware updates
don't need USB after the first flash. The device checks the deployed
manifest for a newer version 20s after boot and every 6h after that; if
found, it downloads and flashes automatically, showing progress on the
LCD. It calls `esp_ota_mark_app_valid_cancel_rollback()` once a boot
reaches steady state, which should make the bootloader roll back a build
that can't get that far — confirmed live for a normal successful update,
not yet deliberately tested against a broken one. Trigger a check
immediately instead of waiting: open `/setup` (see above) and click
"buscar actualizacion ahora".

### Multiple concurrent Claude Code sessions

The bridge tracks state per-project (keyed by the session's working
directory), not as one global status — so running several Claude Code
sessions on the same Mac at once doesn't have them clobber each other.
By default a device shows whichever session posted most recently; to pin
one device to a specific project, set "Proyecto a monitorear" on `/setup`
or the `/flash` wizard to that project's folder name. No match yet (or
not recently) shows a customizable "sin sesión" message instead of stale
data from a different project.

### Extra rotating screens

The main screen (project/status + context %) always shows first. Two
optional extras take turns with it every 4 seconds, but only while a
session is actively working or ready — anything that needs your attention
(a question) or isn't steady-state (compacting/ended/no session) always
keeps its own dedicated screen instead of rotating. Turn them on from
`/setup` (off by default):

- **Tokens y modelo** — input/output token counts and the model's display
  name. Requires the optional statusLine step in the
  [plugin's README](../claude-code-monitor-plugin/README.md) ("token/cost/
  context % numbers"); without it this screen just shows `?` since that
  data never arrives any other way.
- **Red e IP** — a 5-bar WiFi signal indicator, device uptime, and the
  raw IP (handy to get back into `/setup` without the BOOT-reconfigure
  dance above).

### Building from source

**Required one-line patch to the "Improv WiFi Library" dependency** (confirmed
2026-08-23, not yet upstreamed): stock `ImprovWiFiLibrary.cpp`'s
`parseImprovSerial()` sets `_position = 0` and then `return
onCommandCallback(command);` for a successfully-dispatched RPC frame.
`onCommandCallback` returns `true` for known commands, and `handleSerial()`
treats a `true` return as "store this byte" -- so the checksum byte of the
frame that just finished gets written into `_buffer[0]` and `_position` is
left at `1`, not `0`. The *very next* Improv frame sent over that connection
then starts one byte out of phase and is silently dropped in full, byte by
byte, with no error and no way to resync. This is invisible for a single
request-per-connection exchange, but deterministically breaks the second
command sent back-to-back on the same connection -- which is exactly what
the `/flash` wizard does (`GET_CURRENT_STATE` immediately followed by
`GET_WIFI_NETWORKS`), so the WiFi network picker always came back empty.
Fix: in that `if (type == ImprovTypes::ImprovSerialType::TYPE_RPC)` block,
drop the `_position = 0;` line, call `onCommandCallback(command);` without
returning its value, and `return false;` instead -- letting
`handleSerial()`'s own `else { _position = 0; }` branch do the reset
cleanly. (While in there, `getAvailableWifiNetworks()`'s
`std::string{WiFi.RSSI(id)}` also doesn't do what it looks like -- it hits
the `initializer_list<char>` overload and truncates the RSSI int to one
garbage byte; swap in `std::to_string(WiFi.RSSI(id))`.) Apply both by hand
to your installed copy (Arduino IDE → Library Manager → "Improv WiFi
Library") after installing it -- Library Manager reinstalls/updates will
overwrite this patch, so re-apply after any update to that library.

---

## claude.ai Usage Monitor

Three PlatformIO projects, same behavior: poll `/api/session` on a deployed
web app, show % of your claude.ai 5-hour session window + % of your 7-day
window consumed.

**⚠ Reads an unofficial, undocumented claude.ai endpoint — not the public
Anthropic API.** See the root [README § Not an official Anthropic API](../README.md#-not-an-official-anthropic-api).
It can change or be blocked without notice, and the credential it needs
(your claude.ai `sessionKey`) is equivalent to your login session — treat
it like a password.

**Nothing is hardcoded.** No firmware file contains a WiFi password, a
backend URL, or a sessionKey — see
[First boot: the setup portal](#first-boot-the-setup-portal) below. Anyone
can flash the same `.bin`/source and configure it for themselves, no
recompiling required.

## claude.ai credentials

Each device needs two values from *your own* logged-in claude.ai session,
entered once during setup (see below) — never hardcoded or shared:

1. Open [claude.ai](https://claude.ai) in a browser, signed in.
2. Open DevTools (⌘⌥I / F12) → Application (Chrome) or Storage (Firefox) →
   Cookies → `https://claude.ai`.
3. Copy the **`sessionKey`** cookie value (starts with `sk-ant-sid...`).
4. Copy the **`lastActiveOrg`** cookie value — that's your Org ID.

`sessionKey` expires roughly every 30 days; when the device starts showing
stale/failed reads, repeat this and re-run the setup portal
(`pio run -t erase` below) to refresh it.

| Variant | Board | Display | Extras | When to use |
|---|---|---|---|---|
| `lcd1602-esp32c3/` | ESP32-C3 Super Mini | HD44780 16×2 char LCD, I2C backpack | Buzzer | Whatever your local electronics store has open tonight |
| `oled-esp32c3/` | ESP32-C3 Super Mini | SSD1306 0.96" I2C 128×64 mono | — | Smallest, cheapest MVP |
| `tft-esp32c3/` | ESP32-C3 Super Mini | ST7789 1.3" IPS SPI 240×240 color | Buzzer + 2 buttons | Bigger screen, alerts, manual controls |

## Bill of materials

**LCD 16×2 variant**
- 1× ESP32-C3 Super Mini
- 1× HD44780 "1602" LCD **with an I2C (PCF8574) backpack** — see the note
  below if yours doesn't have one
- 1× active buzzer module, 3-pin (VCC/GND/IO)
- 4× jumper wires (LCD) + 2× (buzzer)
- 1× mini breadboard
- 1× USB cable (data-capable)

> **No I2C backpack on your LCD?** A bare 16-pin parallel HD44780 works too,
> but needs 6 more GPIOs (RS, E, D4–D7) and a 10kΩ potentiometer for
> contrast — without the pot the screen shows nothing. If your electronics
> store has a standalone "I2C adapter for LCD1602" module, get one; it's a
> few dollars and turns 10+ wires into 4.

**OLED variant**
- 1× ESP32-C3 Super Mini
- 1× SSD1306 OLED, 0.96", I2C, 128×64, 4-pin (GND/VCC/SCL/SDA)
- 4× jumper wires, 1× mini breadboard, 1× USB-C cable

**TFT variant** (adds to the above / replaces the OLED)
- 1× ST7789 IPS TFT, 1.3", SPI, 240×240, 7-pin (GND/VCC/SCL/SDA/RES/DC/CS + BLK)
- 1× active buzzer module, 3-pin (VCC/GND/IO)
- 2× tactile push buttons, 6mm 4-pin
- ~9× jumper wires

Any variant: roughly $12–20 USD total, no soldering required. **Buzzer is
always the active 3-pin module**, not a bare passive piezo — it just needs
`digitalWrite(HIGH/LOW)`, no PWM/tone code and no risk of overdriving a GPIO.

## Wiring — LCD 16×2 variant (`lcd1602-esp32c3/`)

Same I2C bus as the OLED variant:

| LCD backpack pin | ESP32-C3 Super Mini pin |
|---|---|
| VCC | 5V (or 3V3 — dimmer backlight but works) |
| GND | GND |
| SDA | GPIO8 |
| SCL | GPIO9 |

| Buzzer module pin | ESP32-C3 Super Mini pin |
|---|---|
| VCC | 3V3 |
| GND | GND |
| I/O | GPIO10 |

The firmware auto-detects the LCD's I2C address (tries `0x27`, then `0x3F`,
the two common PCF8574/PCF8574A defaults) — you don't need to know which one
your unit ships at.

The rate-limit bar isn't just 10 on/off blocks: it uses 5 custom
characters (1-5 columns lit per cell, the classic HD44780 "analog bar
graph" trick) for 50 real steps of resolution, and sweeps once on boot.

## Wiring — OLED variant (`oled-esp32c3/`)

| OLED pin | ESP32-C3 Super Mini pin |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SDA | GPIO8 |
| SCL | GPIO9 |

## Wiring — TFT variant (`tft-esp32c3/`)

SPI pins on ESP32/ESP32-C3 are software-assignable (not a fixed hardware
default), so we pin them explicitly via `build_flags` in `platformio.ini`
and wire to exactly these:

| TFT pin | ESP32-C3 Super Mini pin |
|---|---|
| VCC | 3V3 |
| GND | GND |
| SCL / SCK | GPIO4 |
| SDA / MOSI | GPIO6 |
| CS | GPIO7 |
| DC | GPIO2 |
| RES / RST | GPIO3 |
| BLK (backlight) | 3V3 (always on) |

| Buzzer module pin | ESP32-C3 Super Mini pin |
|---|---|
| VCC | 3V3 |
| GND | GND |
| I/O | GPIO10 |

| Button | ESP32-C3 Super Mini pin | Other leg |
|---|---|---|
| REFRESH | GPIO0 | GND |
| MODE | GPIO1 | GND |

Buttons use `INPUT_PULLUP` in firmware — no external resistor needed, just
one leg to the GPIO and the other to GND.

Using a classic ESP32 DevKitC instead of a Super Mini? Every variant has an
`-e esp32dev` environment in its `platformio.ini` with the equivalent pins
already set (I2C at the standard SDA=21/SCL=22, buzzer at GPIO13).

## Flashing

```bash
cd firmware/lcd1602-esp32c3   # or oled-esp32c3 / tft-esp32c3
pio run -t upload
pio device monitor
```

No `secrets.h`, no `.env` — there is nothing project-specific to edit
before flashing. The same compiled firmware works for anyone.

## First boot: the setup portal

This is what makes the device reproducible by anyone, not just whoever
compiled it — nothing about *your* WiFi or *your* backend lives in the
firmware.

1. On first boot (or if it ever can't reconnect to a saved WiFi network),
   the device stops trying and starts its own WiFi access point named
   **`ClaudeMonitor-Setup`**. The screen shows "SETUP MODE".
2. From a phone or laptop, connect to that WiFi network. A configuration
   page should open automatically (captive portal); if it doesn't, open
   `http://192.168.4.1` in a browser.
3. Tap **Configure WiFi**, pick your home/office network, enter its
   password, then fill in three more fields:
   - **Backend URL** — the address of *your own* deployment of this repo's
     web app, e.g. `https://your-project.vercel.app` (see the root
     [README](../README.md#deploy) for the one-click deploy). No trailing
     slash.
   - **claude.ai sessionKey** and **claude.ai Org ID** — see
     [claude.ai credentials](#claudeai-credentials) above for how to get
     these from your browser.
4. Save. The device reboots, joins that WiFi network, and starts polling
   `<Backend URL>/api/session` every 30 seconds.

The WiFi credentials, backend URL, sessionKey, and Org ID are all stored in
the ESP32's flash (`Preferences`/NVS) and survive power loss. To
reconfigure later (new WiFi, new deployment, or a refreshed sessionKey once
the old one expires), erase the saved settings and it will boot straight
back into setup mode:

```bash
pio run -t erase   # wipes the whole flash, including saved WiFi/backend
pio run -t upload
```

## Reliability note

Every poll (`POLL_INTERVAL_MS`, default 30s) hits claude.ai's unofficial
usage endpoint through the backend proxy. This isn't a documented API with
uptime guarantees — if claude.ai changes its response shape or blocks the
endpoint, the device will start showing "x" (failed poll) instead of
crashing. Raise the interval if you'd rather poll less aggressively, and
expect to occasionally need a firmware/backend update if the endpoint's
shape changes.
