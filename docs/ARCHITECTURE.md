# Arahin Architecture Overview

Arahin is a two-part motorcycle head-up display (HUD) ecosystem: a **SvelteKit 5 PWA** that performs routing, 3D perspective projection, and binary packet encoding, paired over BLE with a **decoupled multi-board ESP-IDF v5.3 + LVGL v9 firmware** running on ESP32-class displays.

---

## 1. System Topology

```mermaid
flowchart LR
    subgraph PWA ["SvelteKit 5 PWA (src/)"]
        R["Routing & OSM Graph\n(/api/route, OSRM / Google v2)"]
        E["3D Projection & Trail Engine\n(SpatialTransformationEngine)"]
        P["BLE Binary Codec\n(BlePacketProtocol)"]
        F["Web Serial Flasher\n(/flash, 0x0 merged .bin)"]
    end

    subgraph FW ["ESP-IDF v5.3 + LVGL v9 Firmware (hardware/esp32/)"]
        B["NimBLE GATT Server\n(ble_gatt)"]
        U["4-Screen LVGL UI\n(ui_hud, ui_dash, ui_options, ui_standby)"]
        D["display_hal\n(QSPI / SPI / I2C)"]
        I["input_hal\n(Touch / 1-Btn / 2-Btn)"]
        G["gnss_hal (optional)\n(BOARD_HAS_GNSS)"]
    end

    R --> E --> P
    P -- "BLE GATT (0xAA / Nav / 0xBB / 0xFF)" --> B
    B --> U
    U --> D
    I -- "arahin_kilas_signal_t" --> U
    I -- "0xBB upstream" --> B
    G -. "Standalone Speed / Fix" .-> U
    F -. "USB-C ROM Flash (0x0)" .-> FW
```

- **Companion PWA (`src/`)**: SvelteKit 5 + TypeScript + Web Bluetooth + IndexedDB offline storage. Renders a live circular HUD mirror (`HudCanvas.svelte`), manages routes/GPX/off-road trails, and streams compact binary frames over BLE.
- **ESP-IDF Firmware (`hardware/esp32/`)**: Native ESP-IDF v5.3 (CMake/Kconfig, NimBLE, LVGL v9) with strict separation between core UI/protocol logic and board-specific drivers.
- **Web Serial Flasher (`/flash`)**: Browser-based `esptool-js` flasher that writes a single `0x0` merged binary (`bootloader + partition-table + app`) directly over USB-C with zero local toolchain setup.

---

## 2. Multi-Board Decoupling Contract

Core firmware (`main/`) never hardcodes pins, panel controllers, or touch/button ICs. Every board target lives under `hardware/esp32/boards/<board_id>/` and is selected at build time via Kconfig (`CONFIG_ARAHIN_BOARD_*`), wired through `board_config.h`.

| Layer | Files / Symbols | Responsibility |
| :--- | :--- | :--- |
| **Board Definition** | `boards/<id>/board_def.h` | Declares display dimensions, bus type (QSPI/SPI/I2C), GPIOs, `BOARD_DISP_SW_ROTATE`, `BOARD_HAS_TOUCH`, `BOARD_HAS_GNSS`, and capability flags. |
| **Board Hooks** | `boards/<id>/board.c` | Implements optional weak hooks: `board_power_early_init()` (PMIC/rail/expander bring-up before display init) and `board_input_init()` (registers board-owned touch, 1-button, or 2-button drivers). |
| **Config Facade** | `main/board_config.h` | Includes the active `board_def.h` and provides safe defaults for optional features. |
| **Display HAL** | `main/display_hal.*` | Initializes QSPI/SPI/I2C `esp_lcd` panel + LVGL v9 display driver, brightness control, sleep/panel-off, and per-board rotation (`BOARD_DISP_SW_ROTATE` for panels requiring software rotation vs. hardware MADCTL). |
| **Input HAL** | `main/input_hal.*` | Decouples hardware events from UI/BLE. Board drivers emit abstract `arahin_kilas_signal_t` gestures/commands; core firmware dispatches them to the active screen or forwards upstream over BLE. |
| **GNSS HAL (Optional)** | `main/gnss_hal.*` | Compiled when `BOARD_HAS_GNSS=1`. Parses UART NMEA for Level-1 standalone speed, fix status, and trip telemetry when no phone is connected. |

---

## 3. Supported & Target Board Tiers

### Current Supported Boards

| Board ID | MCU | Display | Input | GNSS | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `waveshare_s3_amoled_175` | ESP32-S3 | 1.75" 466×466 CO5300 QSPI AMOLED | CST9217 capacitive touch (I2C) | LC76G onboard UART GNSS | Flagship round AMOLED target; full 4-screen UX, standalone GPS Bike Dash, software rotation support. |
| `gc9a01_round` | ESP32 / ESP32-S3 | 1.28" 240×240 GC9A01 SPI IPS | 1-button (BOOT GPIO) | None (optional external) | Compact round IPS reference target; 1-button short/double/long-press navigation across all screens. |

### Planned Ultra-Budget Targets

| Target Profile | MCU | Display | Est. BOM | Design Notes |
| :--- | :--- | :--- | :---: | :--- |
| **C3 Round / Square TFT** | ESP32-C3 | 240×240 GC9A01 or ST7789 (SPI) | ~$4.00 | Minimal 1-button or 2-button handlebar UI; shares the standard LVGL 240×240 layout. |
| **C3 Micro OLED** | ESP32-C3 | 0.96" 128×64 SSD1306 (I2C) | ~$3.30 | Compact 1-bit monochrome HUD layout (arrow, distance, speed, slim polyline) over `display_hal` I2C. |

---

## 4. BLE Binary Protocol Summary

Arahin uses a single custom NimBLE GATT service with compact binary frames designed to fit inside standard BLE MTU bursts with low latency.

### 4.1. Hardware Descriptor (`0xAA`, Device → PWA)
Sent on connection or read via characteristic so the PWA adapts projection resolution and feature gating to the connected board:
- Header `0xAA`, display width/height, shape/tier flags, firmware major/minor/patch, and capability bitmask (touch, GNSS, rotation, theme support).

### 4.2. Navigation Frames (PWA → Device)
Packed sequentially into a single binary payload with section flags:
- **Section A (Route / Trail Polyline)**: Projected 2D screen-space vertices for the active road or off-road breadcrumb trail. Supports **Ultra nibble compression** (4-bit delta-encoded coordinates) to cut payload size by ~50% while preserving smooth curves.
- **Section B (Intersections / Cross-Streets)**: Optional real OSM side-street branches projected onto the 3D road plane.
- **Section C (Turn-by-Turn & HUD State)**: Maneuver opcode, distance countdown (with TBT delta compression for frequent distance ticks), street/next-turn metadata, speed, and heading.

### 4.3. Upstream Hardware Signals (`0xBB`, Device → PWA)
Board-owned input drivers translate touch swipes, taps, or button presses into abstract `arahin_kilas_signal_t` codes forwarded as `[0xBB, <signal_id>]`:
- View toggles, Look-Ahead enter/exit & scrub steps, mode switches, recenter, and **`0x0D` intentional disconnect** (triggered from Options → BLE Link so the PWA cleanly suppresses auto-reconnect).

### 4.4. Control, Telemetry & State Sync (`0xFF 0x01..0x07`, Bidirectional)
Framed control opcodes prefixed with `0xFF`:
- `0xFF 0x01` — **Display / Brightness** sync.
- `0xFF 0x02` — **Color Theme** selection (Neon Cyan, Mono, Solar Amber, Forest Green, Stealth Crimson).
- `0xFF 0x03` — **View / Screen** sync (3D HUD, Bike Computer Dash, Options).
- `0xFF 0x04` — **Navigation / Compass Mode** & Look-Ahead state sync (Route vs. Off-Road Compass, Look-Ahead active/offset).
- `0xFF 0x05` — **Telemetry & Battery** sync (phone battery %, HUD battery %, trip distance, ride time, clock/speed metadata).
- `0xFF 0x06` — **Layout / TBT Dock & Rotation** configuration sync.
- `0xFF 0x07` — **Session / Trip Reset** and device control commands.
