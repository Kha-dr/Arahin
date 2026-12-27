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
  - Working board targets: `waveshare_s3_amoled_175` (466×466 CO5300 QSPI AMOLED + CST9217 touch) and `gc9a01_round` (240×240 GC9A01 SPI + 1-button BOOT).
  - Board-owned input abstraction (`arahin_kilas_signal_t`) with 2:1 cardinal axis-locked touch swipes and 1-button short/double/long-press mapping.
  - Display-Off activity sleep keeping USB-JTAG, touch/button wake, and BLE alive.
- **4-Screen Kilas UX**
  - Disconnected: Standby Pairing QR ↔ Options.
  - Connected: 3D Vector HUD (Route mode, Off-Road Compass mode with sky-blue dashed breadcrumb trail, Amber modal Look-Ahead hiding TBT/compass) ↔ Bike Computer Dash (96px speed / 68px standby clock, bezel ticks, spread header) ↔ Capability-driven Options (TBT Dock, Brightness, Theme, Rotation 0/90/180/270°, BLE Link disconnect, About).
- **Web Serial Flasher (`/flash`) & Wireless BLE OTA**
  - Browser-based `0x0` merged-binary USB-C flashing directly from the PWA for initial bootstrap.
  - Dual `ota_0` / `ota_1` ESP-IDF partition table (fits 4 MB / 8 MB / 16 MB flash) with automatic rollback on failed boot.
  - SHA-256 verified wireless chunked BLE OTA (`OTA_CHAR` `19b10006-...`) from the PWA Bluetooth modal with `ota_manifest.json` version check, local `.bin` upload, and on-device progress screen.

---

## 2. Near-Term

- **Ultra-Budget Board Profiles**
  - `esp32_c3_tft_240`: ESP32-C3 + 240×240 GC9A01 / ST7789 SPI display (~$4 BOM) with 1-button / 2-button input.
  - `esp32_c3_oled_128x64`: ESP32-C3 + 0.96" SSD1306 128×64 I2C OLED (~$3.30 BOM) with a dedicated compact 1-bit HUD layout.
- **12V Motorcycle Power Cable & Stator Protection**
  - Inline protected 12V → 5V USB-C power module compatible with any off-the-shelf ESP32 HUD board (see [`hardware/HARDWARE_MASTER_CHECKLIST.md`](../hardware/HARDWARE_MASTER_CHECKLIST.md#2--automotive-electrical--power-supply-12v-stator-protection)):
    - Load-dump TVS clamp (`SMAJ24A` / `SMBJ24A`), reverse-polarity Schottky (`SS34` / `B340A`), and 1A resettable PPTC fuse.
    - Wide-input automotive buck regulator (`≥40V` input, e.g. `LM5008` / `TPS5430` / `MP1584EN`) with clean 5.0V output and input/output filtering (`100µF 50V`, `22µF` + `0.1µF`).
- **Real-World Road-Test Tuning**
  - Sunlight legibility, vibration/gloved touch threshold tuning, and BLE reconnect resilience across ignition cycles.

---

## 3. Parked / Future

These tracks are intentionally deferred until the core firmware and budget hardware tiers are road-proven:

- **Native Android & iOS Apps (CapacitorJS)** — Parked in [`docs/future/CAPACITOR_PLAN.md`](future/CAPACITOR_PLAN.md). Covers Android Foreground Service, Doze exemption, native CoreBluetooth for iOS, adaptive GPS polling, and Play Store / App Store publishing.
- **Custom Motorcycle PCB, 12V Protection & IP67 Enclosure** — Parked in [`docs/future/HARDWARE_PLAN.md`](future/HARDWARE_PLAN.md). Covers automotive 12V load-dump TVS protection, buck regulator, 12V accu voltage divider, LOCA optical bonding, and CNC/PETG handlebar enclosures.
- **Commercial Provisioning & Hardware Security** — ESP32 Secure Boot v2 (RSA-3072), AES-256 Flash Encryption, Secure Download Mode, factory eFuse provisioning scripts, and two-tier hardware feature gating.
