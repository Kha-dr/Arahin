# 🏍️ ARAHIN — Motorcycle HUD & Smart Navigation Ecosystem

[![Build & Release](https://github.com/khad1r/Arahin/actions/workflows/build-and-release.yml/badge.svg)](https://github.com/khad1r/Arahin/actions/workflows/build-and-release.yml)
[![SvelteKit](https://img.shields.io/badge/SvelteKit-5.x-FF3E00?logo=svelte&logoColor=white)](https://svelte.dev)
[![ESP32](https://img.shields.io/badge/Hardware-ESP32%20%7C%20S3%20%7C%20C3-E7352C?logo=espressif&logoColor=white)](https://espressif.com)
[![Zepp OS](https://img.shields.io/badge/Smartwatch-Zepp%20OS%203.0%2B-00D1B2)](https://zepp.com)
[![License](https://img.shields.io/badge/License-Proprietary-red.svg)](LICENSE)

**Arahin** is an ultra-low-latency, glanceable motorcycle Heads-Up Display (HUD) and smart navigation ecosystem. It connects a mobile Progressive Web App (PWA) to round/rectangular handlebar HUD screens (ESP32) and smartwatches (Amazfit / Zepp OS) via high-speed Bluetooth Low Energy (BLE).

🌐 **Live Web Application**: [https://arahin.pages.dev](https://arahin.pages.dev)

---

## ⚡ Key Highlights

- 🧭 **60 FPS Hardware-Accelerated Vector HUD**: Real-time heading-up transformation, road polyline streaming, range rings, and ghost crossroads for spatial awareness.
- 📱 **Zero-Install Web Bluetooth (BLE)**: Seamless connection directly from Google Chrome / Microsoft Edge on Android & iOS without third-party app stores.
- ⚡ **1-Click In-Browser Web Flasher**: Flash firmware directly to ESP32 boards via Web Serial (`/flash`) without installing PlatformIO or the Arduino IDE.
- ⌚ **Zepp OS Smartwatch Support**: Native navigation companion app for Amazfit Active 2, Balance, Cheetah, and T-Rex with Digital Crown & Touch gesture scrubbing.
- 🕹️ **Decoupled Physical & Touch Inputs**: Full support for rotary jog dials, push buttons, and capacitive touchscreens (CST816S / FT6236).
- 🛰️ **Smart Navigation Engines**:
  - Google Maps URL resolution (`maps.app.goo.gl`, place IDs, multi-stop routes).
  - Off-route automatic rerouting (consecutive tick detection + cooldown).
  - Dead reckoning & distance countdown monotonicity.
  - Scale-aware look-ahead route scrubbing with 5-second auto-recenter.
- 🎨 **5 Optical Themes & PWM Dimming**: Classic White, Fighter-Jet Cyan, High-Vis Amber, Matrix Emerald, and OLED Monochrome with real-time backlight control.
- 🌍 **Bilingual & Offline-Ready**: Full Indonesian & English language support and offline route caching.

---

## 🏗️ Architecture & Ecosystem

```
┌─────────────────────────────────────────────────────────────┐
│                 ARAHIN NAVIGATION PWA                       │
│             (SvelteKit 5 + TypeScript + Leaflet)            │
│  - Route Planning & Parsing (Google Maps URLs / Search)     │
│  - Spatial Transformation & Intersection Extraction         │
│  - Binary Frame Delta Encoder (Vectors + TBT + Controls)   │
│  - Web Bluetooth GATT & Web Serial Firmware Flasher         │
└──────────────┬───────────────────────────────┬──────────────┘
               │ Bluetooth LE (0xAA/0xBB)      │ Bluetooth LE
               ▼                               ▼
┌──────────────────────────────┐ ┌─────────────────────────────┐
│    KILAS ESP32 HUD SDK       │ │     ZEPP OS SMARTWATCH      │
│ (GC9A01 / ST7789 / SSD1306)  │ │ (Amazfit Active 2, Balance) │
│ - Double-Buffered 60 FPS HUD │ │ - 60 FPS Canvas Renderer    │
│ - Hardware Input Bus         │ │ - Digital Crown Navigation  │
│ - Approaching Safety Alerts  │ │ - AMOLED Battery Saving     │
└──────────────────────────────┘ └─────────────────────────────┘
```

---

## 📂 Repository Structure

```
Arahin/
├── .github/workflows/         # CI/CD pipelines (Firmware compilation, tests, releases)
├── hardware/
│   ├── esp32/                 # Kilas Arahin ESP32 C++ SDK & Firmware (PlatformIO / Arduino)
│   │   ├── examples/          # Basic HUD, Physical Inputs, Touch, Safety Outputs
│   │   ├── src/               # BLE GATT server, HUD renderer, packet parser, input adapters
│   │   └── platformio.ini     # Build environments for GC9A01, ST7789, SSD1306, ESP32-S3
│   └── zeppos/                # Amazfit smartwatch HUD app (Zepp OS 3.0+ SDK)
├── scripts/                   # Automated build & version synchronization scripts
├── src/                       # SvelteKit 5 Progressive Web Application
│   ├── lib/
│   │   ├── components/        # HUD preview canvas, Map, Flasher, Turn cards
│   │   ├── engine/            # BLE protocol, Navigation, Spatial transform, Rerouting
│   │   └── i18n/              # Indonesian and English locale definitions
│   └── routes/                # PWA pages (/ , /flash, /settings)
├── static/
│   └── firmware/              # Precompiled production ESP32 binaries for Web Flasher
└── tests/                     # 70+ Automated unit tests (Node.js test runner)
```

---

## 🚀 Quick Start (Web Application)

### Prerequisites
- Node.js 20+ (Node.js 22 LTS recommended)
- npm 9+

### Installation & Development
```bash
# 1. Clone repository
git clone https://github.com/khad1r/Arahin.git
cd Arahin

# 2. Install dependencies
npm install

# 3. Start local development server (with HTTPS for Web Bluetooth)
npm run dev
```

Open `https://localhost:5173` in Google Chrome or Microsoft Edge.

### Testing & Verification
```bash
# Run the complete test suite (70+ unit tests)
npm test

# Run Svelte and TypeScript type checking
npm run check
```

---

## 🔌 Hardware Setup & Firmware Compilation

### Option 1: Browser 1-Click Flasher (No CLI required)
1. Open the Web App at [https://arahin.pages.dev/flash](https://arahin.pages.dev/flash).
2. Connect your ESP32 board via USB.
3. Select your display target (e.g., 1.28" Round GC9A01) and click **"Connect & Flash Board"**.

### Option 2: PlatformIO CLI
```bash
# Build firmware binaries for all targets into static/firmware/
npm run build:firmware

# Or build and upload directly to a connected ESP32
cd hardware/esp32
pio run -e esp32_gc9a01_round --target upload
```

### Supported Hardware Targets
| Target ID | Display Controller | Resolution | Shape | Input Support |
| :--- | :--- | :--- | :--- | :--- |
| `esp32_gc9a01_round` | GC9A01 SPI | 240×240 | Circle | Buttons, Rotary Encoder |
| `esp32_gc9a01_touch` | GC9A01 + CST816S | 240×240 | Circle | Capacitive Touch (Swipe/Tap) |
| `esp32_st7789_rect` | ST7789 SPI | 240×240 | Square | Buttons, Rotary Encoder |
| `esp32_ssd1306_oled` | SSD1306 I2C | 128×64 | Rect | Buttons |

---

## 📡 Bluetooth LE GATT Specification

- **Advertised Name**: `Kilas Arahin`
- **Primary Service UUID**: `19b10000-e8f2-537e-4f6c-d104768a1214`
- **Characteristics**:
  - `19b10001-...`: Combined Unified Frame (Vectors + Intersections + TBT in single BLE packet)
  - `19b10002-...`: Road Vector Polyline Stream (4-bit nibble delta compressed)
  - `19b10003-...`: Crossroads & Intersecting Side Streets
  - `19b10004-...`: Turn-by-Turn Maneuvers, Distances, and Tokenized Street Names
  - `19b10005-...`: Hardware Controls, Geometry Descriptors, and 2-Way Input Signals (`0xBB`)

---

## 📄 License

Copyright © 2026 **Arahin / Khadir**. All rights reserved.

This project and its source code, firmware, hardware designs, and brand assets are **Proprietary and Confidential**. Unauthorized copying, modification, distribution, or reverse engineering is strictly prohibited. See [LICENSE](LICENSE) for details.
