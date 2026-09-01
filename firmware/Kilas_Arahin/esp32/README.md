# Kilas Arahin — ESP32 HUD Display Firmware & C++ SDK

Production-grade C++ SDK and firmware for the **Kilas Arahin** HUD display.

---

## ⚡ 3-Line Quick Start

```cpp
#include <Arduino.h>
#include <KilasArahin.h>

void setup() {
  Kilas.begin(); // Initializes display, BLE GATT server, and event bus
}

void loop() {
  Kilas.update(); // Handles 60FPS DMA rendering, BLE packets, and timers
}
```

---

## 🕹️ Global Input Signal Event Bus (`KilasSignal`)

Developers can trigger navigation actions from **any hardware input**—including push buttons, rotary encoders, capacitive touchscreens, CAN bus signals, or custom serial commands.

```cpp
// 1. Dispatch a signal manually from your custom code
Kilas.dispatchSignal(KilasSignal::LOOK_AHEAD_FORWARD); // Scale-aware forward scrub (+50% viewport)
Kilas.dispatchSignal(KilasSignal::LOOK_AHEAD_BACK);    // Pan back (-50% viewport)
Kilas.dispatchSignal(KilasSignal::RECENTER_GPS);       // Instant snap back to live GPS
Kilas.dispatchSignal(KilasSignal::TOGGLE_TBT);         // Toggle Turn Guidance card
Kilas.dispatchSignal(KilasSignal::CYCLE_THEME);        // Cycle 5 optical color themes
Kilas.dispatchSignal(KilasSignal::STEP_BRIGHTNESS);    // Step PWM screen brightness

// 2. Or use built-in decoupled hardware input adapters:
#include "src/inputs/KilasButton.h"
#include "src/inputs/KilasRotaryEncoder.h"
#include "src/inputs/KilasTouch.h"

KilasButton button1(0);                   // Push button on GPIO 0
KilasRotaryEncoder encoder(14, 27, 26);   // Rotary dial: CLK=14, DT=27, SW=26
KilasTouch touch;                         // CST816S / FT6236 Capacitive Touch
```

---

## 📂 Example Sketches (`examples/`)

| Example Sketch | Description |
| :--- | :--- |
| **`01_BasicHUD`** | Minimal 3-line HUD setup (Display + Bluetooth). |
| **`02_PhysicalInputs`** | Push button and rotary encoder integration. |
| **`03_TouchscreenInput`** | Capacitive touchscreen gesture integration (Swipe/Tap). |
| **`04_SafetyOutputs`** | Turn approaching safety warning callbacks, buzzer & turn LEDs. |

---

## 🔔 Developer Output Hooks & Callbacks

```cpp
void setup() {
  Kilas.begin();

  // 1. Turn Approaching Safety Warning (e.g. within 150m of turn)
  Kilas.onTurnApproaching([](int distanceMeters, uint8_t maneuverType) {
    // Vibrate seat / handlebar buzzer or flash turn LEDs
    digitalWrite(PIN_HAPTIC_BUZZER, HIGH);
  });

  // 2. Bluetooth Connection Status
  Kilas.onConnectionChange([](bool connected) {
    Serial.printf("[BLE] Phone %s\n", connected ? "CONNECTED" : "DISCONNECTED");
  });

  // 3. Global Signal Observer
  Kilas.onSignal([](KilasSignal signal, int param1, int param2) {
    Serial.printf("[Signal] 0x%02X triggered\n", (uint8_t)signal);
  });
}
```

---

## ⚡ Hardware Pinout (1.28" Round GC9A01 LCD — Default VSPI)

| GC9A01 Pin | ESP32 Pin (Standard) | ESP32-S3 Pin | Function |
| :--- | :--- | :--- | :--- |
| **VCC** | `3.3V` or `5V` | `3.3V` or `5V` | Power Supply |
| **GND** | `GND` | `GND` | Ground |
| **SCL / SCK** | `GPIO 18` | `GPIO 12` | SPI Clock |
| **SDA / MOSI** | `GPIO 23` | `GPIO 11` | SPI MOSI Data |
| **DC** | `GPIO 2` | `GPIO 4` | Data / Command Selection |
| **CS** | `GPIO 5` | `GPIO 10` | Chip Select |
| **RST / RES** | `GPIO 4` | `GPIO 5` | Hardware Reset |
| **BLK / LED** | `GPIO 21` (LEDC PWM) | `GPIO 6` | Backlight Brightness Dimming |

---

## 🚀 1-Click Browser Web Flashing (No IDE Required!)

1. Open the Arahin Web App in **Google Chrome** or **Microsoft Edge**.
2. Go to **Settings $\to$ Tab 3 (BLE & Hardware)** and click **"⚡ Open Web Flasher"** (or visit `/flash`).
3. Connect your ESP32 via USB and click **"Connect & Flash Board"**.
4. Select your board's COM port from the browser prompt. Flashing completes in ~15 seconds!

---

## 🛠️ Building with PlatformIO or Arduino IDE

### Option A: PlatformIO (Recommended)
```bash
cd firmware/Kilas_Arahin/esp32
# Build and upload for standard ESP32 with GC9A01 Round LCD
pio run -e esp32_gc9a01_round --target upload

# Or build for ESP32 with CST816S Touch
pio run -e esp32_gc9a01_touch --target upload
```

### Option B: Arduino IDE
1. Install **ESP32 Board Package** in Arduino Board Manager (`https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json`).
2. Install Libraries via Library Manager:
   - `NimBLE-Arduino` by h2zero (v1.4.2+)
   - `TFT_eSPI` by Bodmer (v2.5.43+)
3. Open `esp32.ino` (or any sketch in `examples/`), select your ESP32 board, and click **Upload**.

---

## 📡 Bluetooth GATT Specification

- **Advertised Name**: `Kilas Arahin`
- **Primary Service UUID**: `19b10000-e8f2-537e-4f6c-d104768a1214`
- **Characteristics**:
  - `19b10001-...`: Combined Unified Frame (Vectors + Intersections + TBT)
  - `19b10002-...`: Road Vector Polyline Stream (4-bit nibble delta compressed)
  - `19b10003-...`: Crossroads & Intersecting Side Streets (4 bytes/segment)
  - `19b10004-...`: Turn-by-Turn Maneuvers & Clean Street Names
  - `19b10005-...`: Hardware Controls, Descriptor & 2-Way Input Signals (`0xBB`)
