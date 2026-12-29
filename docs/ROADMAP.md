# Arahin Roadmap

This roadmap tracks what is **built and working today**, what is **planned next**, and what is **parked for future phases**.

---

## 1. Completed

- **Companion PWA Core (`src/`)**
  - SvelteKit 5 + TypeScript web app with Google Routes v2 / OSRM failover, rate-limited `/api/*` endpoints, and 3D perspective road + OSM intersection projection (`SpatialTransformationEngine`).
  - GPX file import, off-road breadcrumb trail recording, 1-tap backtrack, GPX export, and IndexedDB offline route storage.
  - Compact BLE binary codec (`BlePacketProtocol`) with Ultra 4-bit nibble vector compression, TBT delta ticks, `0xAA` hardware descriptor handshake, `0xBB` upstream signals (including `0x0D` intentional disconnect), and `0xFF 0x01..0x07` state sync.
- **Multi-Board ESP-IDF v5.3 + LVGL v9 Firmware (`hardware/esp32/`)**
  - Decoupled board architecture (`boards/<id>/board_def.h` + `board.c` weak hooks, `board_config.h`, `display_hal`, `input_hal`).
  - Working board target: `waveshare_s3_amoled_175` (466×466 CO5300 QSPI AMOLED + CST9217 touch).
  - Board-owned input abstraction (`arahin_kilas_signal_t`) with 2:1 cardinal axis-locked touch swipes and 1-button short/double/long-press mapping.
  - Display-Off activity sleep keeping USB-JTAG, touch/button wake, and BLE alive.
- **4-Screen Kilas UX**
  - Disconnected: Standby Pairing QR ↔ Options.
  - Connected: 3D Vector HUD (Route mode, Off-Road Compass mode with sky-blue dashed breadcrumb trail, Amber modal Look-Ahead hiding TBT/compass) ↔ Bike Computer Dash (96px speed / 68px standby clock, bezel ticks, spread header) ↔ Capability-driven Options (TBT Dock, Brightness, Theme, Rotation 0/90/180/270°, BLE Link disconnect, About).
- **Web Serial Flasher (`/flash`) & Wireless BLE OTA**
  - Browser-based `0x0` merged-binary USB-C flashing directly from the PWA for initial bootstrap.
  - Dual `ota_0` / `ota_1` ESP-IDF partition table (fits 4 MB / 8 MB / 16 MB flash) with automatic rollback on failed boot.
  - SHA-256 verified wireless chunked BLE OTA (`OTA_CHAR` `19b10006-...`) from the PWA Bluetooth modal with `ota_manifest.json` version check, local `.bin` upload, and on-device progress screen.
- **Offline Open-Source Maps & In-Phone Offline Routing**
  - `MapLibre GL JS` + `PMTiles` vector tile rendering directly from browser OPFS (`OpfsPmtilesSource`) with dark/light styling and zero-regression Leaflet online fallback.
  - In-phone `OfflineGraphRouter` (A* shortest-path routing, Turn-by-Turn maneuver synthesis, and ghost intersection extraction) backed by downloadable/importable OPFS road graphs.
  - Unlimited-waypoint open-source OSRM / BRouter routing alongside `Auto`, `Open-Source OSM`, `Offline Only`, and `Google` routing modes.

---

## 2. Near-Term

- **Ultra-Budget All-in-One Board Profiles**
  - `esp32_cyd_28`: ESP32-2432S028R ("CYD") 2.8" `240×320` Color TFT (ILI9341 / ST7789 SPI) + resistive touch + PWM backlight (~$8–$12 zero-solder color HUD; works with existing `hud_ui` rect layout).
  - `esp32_c3_oled_130`: ESP32-C3 + integrated 1.3" `128×64` White OLED (SH1106/SSD1306 I2C) + 1-button `BOOT` (~$5 zero-solder minimalist HUD with dedicated compact 1-bit split layout).
  - `esp32_c3_oled_042`: ESP32-C3 SuperMini + integrated 0.42" `72×40` SSD1306 I2C OLED (`SDA=5, SCL=6`) + 1-button `BOOT` (~$4 micro HUD supporting swap between TBT-only, Flat 2D Route, and Compass; advertises `ARAHIN_HW_CAP_3D_TILT = 0` over BLE so the PWA locks to flat 2D and hides 3D Tilt / Ghost Roads / Color Palette).
- **12V Motorcycle Power Dock & Stator Protection**
  - Full circuit plan, waterproofing guide & budget BOM (~$6.50 DIY / ~$14–$18 mini-PCB) in [`docs/POWER_DOCK_PLAN.md`](POWER_DOCK_PLAN.md).
  - Direct **5V pogo-pin / magnetic dock** power feed into the HUD (`5V` + `GND` pads, no exposed USB-C port on the handlebar) supplied by an ignition-switched (`ACC`) under-fairing 12V → 5V protected buck (`SMBJ24A` TVS, `SS34` Schottky, `1A` PPTC, `XL7015` 80V buck).
- **Real-World Road-Test Tuning**
  - Sunlight legibility, vibration/gloved touch threshold tuning, and BLE reconnect resilience across ignition cycles.

---

## 3. Parked / Future

These tracks are intentionally deferred until the core firmware and budget hardware tiers are road-proven:

- **Native Android & iOS Apps (CapacitorJS)** — Parked in [`docs/future/CAPACITOR_PLAN.md`](future/CAPACITOR_PLAN.md). Covers Android Foreground Service, Doze exemption, native CoreBluetooth for iOS, adaptive GPS polling, and Play Store / App Store publishing.
- **Custom Motorcycle PCB, 12V Protection & IP67 Enclosure** — Parked in [`docs/future/HARDWARE_PLAN.md`](future/HARDWARE_PLAN.md). Covers automotive 12V load-dump TVS protection, buck regulator, 12V accu voltage divider, LOCA optical bonding, and CNC/PETG handlebar enclosures.
  - *Parked CAD / PCB Tooling Stack*: **12V→5V magnetic pogo mini-PCB + 3D dock** via `tscircuit` (TSX → JLCPCB Gerbers/BOM/CPL) + `sculta` (headless Rust CAD → 3MF/STL/STEP); **36mm ESP32-S3 custom PCB + CNC pod** via `atopile` (`.ato` → LCSC BOM + KiCad export) + `sculta` + final KiCad layout polish.
- **Commercial Provisioning & Hardware Security** — ESP32 Secure Boot v2 (RSA-3072), AES-256 Flash Encryption, Secure Download Mode, factory eFuse provisioning scripts, and two-tier hardware feature gating.
