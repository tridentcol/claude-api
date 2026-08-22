// Claude Monitor — LCD/I2C/Buzzer DEEP Hardware Test
// ESP32 DevKit (classic 30-pin) + LCD 16x2 I2C backpack + active buzzer.
//
// Standalone diagnostic, no WiFi/backend/WiFiManager involved. Open
// Tools > Serial Monitor at 115200 baud right after uploading.
//
// Wiring: LCD SDA->GPIO21, SCL->GPIO22, VCC->5V, GND->GND.
//         Buzzer +->GPIO13, -->GND.

#include <LiquidCrystal_I2C.h>
#include <Wire.h>

#define LCD_SDA 21
#define LCD_SCL 22
#define BUZZER_PIN 13

LiquidCrystal_I2C *lcd = nullptr;
uint8_t stableAddr = 0;

// ---------- Pre-I2C electrical sanity check ----------
// Before touching the Wire library at all, check whether SDA/SCL are being
// pulled HIGH by something external (the backpack's onboard pull-ups, if
// present and powered) or are floating/shorted. This isolates a wiring or
// power problem from an I2C protocol problem.
void checkLinePullups() {
  Serial.println("--- Chequeo electrico de SDA/SCL (antes de tocar I2C) ---");
  int pins[2] = {LCD_SDA, LCD_SCL};
  const char *names[2] = {"SDA (GPIO21)", "SCL (GPIO22)"};

  for (int i = 0; i < 2; i++) {
    pinMode(pins[i], INPUT_PULLDOWN);
    delay(5);
    int withPulldown = digitalRead(pins[i]);

    pinMode(pins[i], INPUT_PULLUP);
    delay(5);
    int withPullup = digitalRead(pins[i]);

    Serial.print(names[i]);
    Serial.print(": con pulldown interno lee ");
    Serial.print(withPulldown == HIGH ? "HIGH" : "LOW");
    Serial.print(" | con pullup interno lee ");
    Serial.println(withPullup == HIGH ? "HIGH" : "LOW");

    if (withPulldown == HIGH) {
      Serial.print("  -> Algo externo jala ");
      Serial.print(names[i]);
      Serial.println(" a HIGH incluso contra el pulldown interno.");
      Serial.println("     Buena senal: el modulo esta alimentado y aporta pull-up.");
    } else if (withPullup == LOW) {
      Serial.print("  -> ");
      Serial.print(names[i]);
      Serial.println(" se queda en LOW incluso con pullup interno activado.");
      Serial.println("     Mala senal: posible corto a GND en ese cable/pin.");
    } else {
      Serial.print("  -> ");
      Serial.print(names[i]);
      Serial.println(" solo responde al pull interno del ESP32.");
      Serial.println("     El modulo no aporta su propio pull-up (puede ser normal, o no esta conectado).");
    }
  }
  Serial.println();
}

// ---------- Multi-pass I2C scan with stability report ----------
void scanI2CStable(int passes) {
  Serial.print("--- Escaneo I2C, ");
  Serial.print(passes);
  Serial.println(" pasadas (para separar direcciones reales de ruido) ---");

  int hits[128] = {0};

  for (int p = 0; p < passes; p++) {
    for (uint8_t addr = 1; addr < 127; addr++) {
      Wire.beginTransmission(addr);
      uint8_t err = Wire.endTransmission();
      if (err == 0) hits[addr]++;
    }
    delay(50);
  }

  stableAddr = 0;
  int totalSeen = 0;
  for (uint8_t addr = 1; addr < 127; addr++) {
    if (hits[addr] > 0) {
      totalSeen++;
      Serial.print("  0x");
      if (addr < 16) Serial.print("0");
      Serial.print(addr, HEX);
      Serial.print(" -> visto en ");
      Serial.print(hits[addr]);
      Serial.print("/");
      Serial.print(passes);
      Serial.print(" pasadas");
      if (hits[addr] == passes) {
        Serial.print("  [ESTABLE]");
        if ((addr >= 0x20 && addr <= 0x27) || (addr >= 0x38 && addr <= 0x3F)) {
          stableAddr = addr;
        }
      } else {
        Serial.print("  [RUIDO / intermitente]");
      }
      Serial.println();
    }
  }

  if (totalSeen == 0) {
    Serial.println("  Nada respondio en ninguna pasada. Bus muerto o desconectado.");
  } else if (stableAddr != 0) {
    Serial.print("=> Direccion real del LCD: 0x");
    Serial.println(stableAddr, HEX);
  } else {
    Serial.println("=> Ninguna direccion estable en el rango esperado (0x20-0x27, 0x38-0x3F).");
    Serial.println("   Lo que aparecio es ruido electrico, no un LCD real.");
  }
  Serial.println();
}

// ---------- Detailed error code for the two common addresses ----------
void probeCommonAddresses() {
  Serial.println("--- Prueba directa a las 2 direcciones mas comunes ---");
  uint8_t candidates[2] = {0x27, 0x3F};
  for (int i = 0; i < 2; i++) {
    Wire.beginTransmission(candidates[i]);
    uint8_t err = Wire.endTransmission();
    Serial.print("  0x");
    Serial.print(candidates[i], HEX);
    Serial.print(" -> endTransmission() = ");
    Serial.print(err);
    Serial.print(" (");
    switch (err) {
      case 0: Serial.print("OK, ACK recibido"); break;
      case 1: Serial.print("dato muy largo para el buffer"); break;
      case 2: Serial.print("NACK en la direccion -- nadie respondio ahi"); break;
      case 3: Serial.print("NACK en el dato"); break;
      case 4: Serial.print("otro error de bus"); break;
      case 5: Serial.print("timeout"); break;
      default: Serial.print("codigo desconocido"); break;
    }
    Serial.println(")");
  }
  Serial.println();
}

void testBuzzer() {
  Serial.println("--- Prueba de buzzer: 3 beeps cortos ---");
  for (int i = 0; i < 3; i++) {
    digitalWrite(BUZZER_PIN, HIGH);
    delay(150);
    digitalWrite(BUZZER_PIN, LOW);
    delay(150);
  }
  Serial.println("Fin de la prueba (si no sono: revisa polaridad +/-, o el pin GPIO13).");
  Serial.println();
}

// Fills the whole screen with solid blocks -- far more visible than thin
// text if contrast is marginal, since a block either shows or it doesn't.
void lcdContrastTest() {
  Serial.println("--- Prueba de contraste: llenando pantalla con bloques solidos ---");
  lcd->clear();
  for (int row = 0; row < 2; row++) {
    lcd->setCursor(0, row);
    for (int col = 0; col < 16; col++) {
      lcd->write((uint8_t)0xFF); // caracter de bloque solido en HD44780
    }
  }
  Serial.println("Si ves 32 cuadros solidos llenando toda la pantalla: hardware OK,");
  Serial.println("el problema anterior era de software/texto. Si sigues sin ver NADA,");
  Serial.println("ajusta el potenciometro de contraste MIENTRAS miras la pantalla.");
  Serial.println();
}

void setup() {
  Serial.begin(115200);
  delay(1500);
  Serial.println();
  Serial.println("======================================");
  Serial.println("  Claude Monitor -- LCD Deep Debug");
  Serial.println("======================================");
  Serial.println();

  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  checkLinePullups();

  Wire.begin(LCD_SDA, LCD_SCL);
  Wire.setClock(100000); // 100kHz, mas tolerante que 400kHz para debug
  delay(100);

  scanI2CStable(10);
  probeCommonAddresses();

  if (stableAddr == 0) {
    Serial.println("No hay direccion estable -- no se puede probar el LCD todavia.");
    Serial.println("Reintentando escaneo cada 5s en el loop...");
  } else {
    lcd = new LiquidCrystal_I2C(stableAddr, 16, 2);
    lcd->init();
    Serial.println("lcd->init() ejecutado -- OK");
    lcd->backlight();
    Serial.println("lcd->backlight() ejecutado -- OK");

    lcdContrastTest();
    delay(4000);

    lcd->clear();
    lcd->setCursor(0, 0);
    lcd->print("HOLA CLAUDE");
    lcd->setCursor(0, 1);
    lcd->print("LCD OK 16x2");
    Serial.println("Ahora deberias ver texto: 'HOLA CLAUDE' / 'LCD OK 16x2'");
    Serial.println();
  }

  testBuzzer();

  Serial.println("Entrando al loop -- reescaneo cada 5s con reporte en vivo.");
  Serial.println();
}

void loop() {
  static unsigned long last = 0;
  static bool backlightOn = true;
  static int counter = 0;
  unsigned long now = millis();

  if (now - last > 5000) {
    last = now;

    if (stableAddr == 0) {
      scanI2CStable(5);
      return;
    }

    backlightOn = !backlightOn;
    if (backlightOn) lcd->backlight(); else lcd->noBacklight();
    counter++;
    lcd->setCursor(0, 1);
    lcd->print("tick ");
    lcd->print(counter);
    lcd->print("    ");

    Serial.print("tick ");
    Serial.print(counter);
    Serial.print(", backlight=");
    Serial.print(backlightOn ? "ON" : "OFF");
    Serial.print(" -- ");

    // Re-sondea la misma direccion en cada tick, para detectar si se
    // vuelve intermitente a mitad de la prueba (no solo al arrancar).
    Wire.beginTransmission(stableAddr);
    uint8_t err = Wire.endTransmission();
    if (err == 0) {
      Serial.print("0x");
      Serial.print(stableAddr, HEX);
      Serial.println(" sigue respondiendo OK");
    } else {
      Serial.print("PERDIMOS la direccion -- err=");
      Serial.println(err);
    }
  }
}
