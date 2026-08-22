# Firmware — Claude Session Monitor

Three PlatformIO projects, same behavior: poll `/api/session` on a deployed
web app, show session tokens + % of the Claude API rate-limit consumed.

**Nothing is hardcoded.** No firmware file contains a WiFi password or a
backend URL — see [First boot: the setup portal](#first-boot-the-setup-portal)
below. Anyone can flash the same `.bin`/source and configure it for
themselves, no recompiling required.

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
   password, and fill in **Backend URL** with the address of *your own*
   deployment of this repo's web app — e.g. `https://your-project.vercel.app`
   (see the root [README](../README.md#deploy) for the one-click deploy).
   No trailing slash.
4. Save. The device reboots, joins that WiFi network, and starts polling
   `<Backend URL>/api/session` every 30 seconds.

Both the WiFi credentials and the backend URL are stored in the ESP32's
flash (`Preferences`/NVS) and survive power loss. To reconfigure later
(new WiFi, new deployment URL), erase the saved settings and it will boot
straight back into setup mode:

```bash
pio run -t erase   # wipes the whole flash, including saved WiFi/backend
pio run -t upload
```

## Cost note

Every poll (`POLL_INTERVAL_MS`, default 30s) is one real, small
(`max_tokens` ≈ 16) call to `client.messages.create` on the backend — real
spend, not free telemetry. Raise the interval if you want the device
running unattended for a long time.
