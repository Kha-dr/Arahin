# Arahin Roadmap

This roadmap tracks what is **built and working today**, what is **planned next**, and what is **parked for future phases**.

---

## 1. Completed

- **Companion PWA Core (`src/`)**
  - SvelteKit 5 + TypeScript web app with Google Routes v2 / OSRM failover, rate-limited `/api/*` endpoints, and 3D perspective road + OSM intersection projection (`SpatialTransformationEngine`).
  - GPX file import, off-road breadcrumb trail recording, 1-tap backtrack, GPX export, and IndexedDB offline route storage.
  - Compact BLE binary codec (`BlePacketProtocol`) with Ultra 4-bit nibble vector compression, TBT delta ticks, `0xAA` hardware descriptor handshake, `0xBB` upstream signals (including `0x0D` intentional disconnect), and `0xFF 0x01..0x07` state sync.
- **Multi-Board ESP-IDF v5.3 + LVGL v9 Firmware (`hardware/esp32/`)**
  - Decoupled board architecture (`boards/<id>/board_def.h` + `board.c` weak hooks, `board_config.h`, `display_hal`, `input_hal`, optional `gnss_hal`).
  - Working board targets: `waveshare_s3_amoled_175` (466×466 CO5300 QSPI AMOLED + CST9217 touch + LC76G GNSS) and `gc9a01_round` (240×240 GC9A01 SPI + 1-button BOOT).
  - Board-owned input abstraction (`arahin_kilas_signal_t`) with 2:1 cardinal axis-locked touch swipes and 1-button short/double/long-press mapping.
  - Display-Off activity sleep keeping USB-JTAG, touch/button wake, and BLE alive.
- **4-Screen Kilas UX**
  - Disconnected: Standby Pairing QR ↔ Standalone GPS Bike Dash (`BOARD_HAS_GNSS`) ↔ Options.
  - Connected: 3D Vector HUD (Route mode, Off-Road Compass mode with sky-blue dashed breadcrumb trail, Amber modal Look-Ahead hiding TBT/compass) ↔ Bike Computer Dash (96px speed / 68px standby clock, bezel ticks, spread header) ↔ Capability-driven Options (TBT Dock, Brightness, Theme, Rotation 0/90/180/270°, BLE Link disconnect, About).
- **Level-1 Standalone GNSS**
  - Onboard UART NMEA parsing (`gnss_hal`) powering the phone-free Standalone GPS Bike Dash on GNSS-equipped boards.
- **Web Serial Flasher (`/flash`)**
  - Browser-based `0x0` merged-binary USB-C flashing directly from the PWA.

---

## 2. Near-Term

- **Ultra-Budget Board Profiles**
  - `esp32_c3_tft_240`: ESP32-C3 + 240×240 GC9A01 / ST7789 SPI display (~$4 BOM) with 1-button / 2-button input.
  - `esp32_c3_oled_128x64`: ESP32-C3 + 0.96" SSD1306 128×64 I2C OLED (~$3.30 BOM) with a dedicated compact 1-bit HUD layout.
- **Wireless BLE OTA Updates**
  - Dual `ota_0` / `ota_1` ESP-IDF partition table with automatic rollback on failed boot.
  - Firmware manifest check and wireless chunked BLE OTA push from the PWA with on-device progress screen.
- **Real-World Road-Test Tuning**
  - Sunlight legibility, vibration/gloved touch threshold tuning, BLE reconnect resilience across ignition cycles, and GNSS cold/warm start behavior on motorcycles.

---

## 3. Parked / Future

These tracks are intentionally deferred until the core firmware and budget hardware tiers are road-proven:

- **Native Android & iOS Apps (CapacitorJS)** — Parked in [`docs/future/CAPACITOR_PLAN.md`](future/CAPACITOR_PLAN.md). Covers Android Foreground Service, Doze exemption, native CoreBluetooth for iOS, adaptive GPS polling, and Play Store / App Store publishing.
- **Custom Motorcycle PCB, 12V Protection & IP67 Enclosure** — Parked in [`docs/future/HARDWARE_PLAN.md`](future/HARDWARE_PLAN.md). Covers automotive 12V load-dump TVS protection, buck regulator, 12V accu voltage divider, LOCA optical bonding, and CNC/PETG handlebar enclosures.
- **Standalone LittleFS Track Follower & Ride Logger** — On-device `/tracks/` GPX route storage (`0xFD` upload), phone-free 3D vector following, and adaptive deadband binary ride logging (`0xFE` BLE sync to PWA).
- **Commercial Provisioning & Hardware Security** — ESP32 Secure Boot v2 (RSA-3072), AES-256 Flash Encryption, Secure Download Mode, factory eFuse provisioning scripts, and two-tier hardware feature gating.
