# Architecture

Arahin splits navigation work between two pieces: a static SvelteKit 5 web app on your phone and an ESP-IDF v5.3.1 + LVGL v9 firmware (**Kilas Arahin**) on the handlebar display.

There is no Arahin backend server. Everything runs in the browser and on the ESP32.

```mermaid
flowchart LR
    subgraph Phone ["Arahin Web App (src/)"]
        Route["Route Planner\n(OSRM / BRouter / Google / Offline A*)"]
        Baker["Tile & Route Baker\n(.akt tiles, .akr route)"]
        BleClient["Web Bluetooth Client\n(pose, TBT, sync, trip pull)"]
        Flasher["Web Serial Flasher (/flash)\n(esptool-js, pre-flash checks)"]
    end

    subgraph Board ["Kilas Arahin ESP32 Firmware (hardware/esp32/)"]
        Gatt["NimBLE GATT Server\n(ble_arahin)"]
        Store["Local Storage\n(/sd or /spiflash: maps, trips)\nRAM: active .akr route"]
        Sensors["Onboard Sensors\n(LC76G GPS + QMI8658 IMU)"]
        Ui["LVGL v9 HUD\n(HUD, Tele Dash, Options, Standby)"]
    end

    Route --> Baker --> BleClient
    BleClient <-->|"BLE GATT"| Gatt
    Gatt <--> Store
    Sensors --> Ui
    Sensors --> Store
    Store --> Ui
    Flasher -.->|"USB-C (0x0)"| Board
```

## 1. Web App (`src/`)

The browser app handles tasks that benefit from a larger screen and internet access:

- **Route planning and search**: Resolves places, Google Maps links, GPX files, and multi-stop waypoints.
- **Tile baking**: Downloads OpenStreetMap road geometry for the area around your route or position and packs it into small `.akt` vector tiles cached in IndexedDB.
- **HUD preview**: Renders the same 2D/3D road projection in `HudCanvas.svelte` so settings (zoom, tilt, banner height, road width, theme) match the board.
- **BLE link**: Syncs missing `.akt` tiles and the active `.akr` route to the board, then streams compact pose, turn-by-turn, and telemetry updates.
- **Web Serial flasher (`/flash`)**: Flashes factory `.bin` files at `0x0` over USB after checking image magic, chip ID, partition layout, and physical flash size.

## 2. ESP32 Firmware (`hardware/esp32/`)

The firmware is written in C on ESP-IDF v5.3.1 with LVGL v9 and NimBLE. It avoids per-frame heap allocation and keeps rendering, storage, and hardware drivers in separate components:

- `components/board_config/`: Selects the active board at build time (`boards/<id>/board_def.h` and `board.c`). Core UI and protocol code never hardcode pins or display controllers.
- `components/display_hal/`: Drives QSPI, SPI, or I2C displays, brightness, software or hardware rotation, and panel sleep.
- `components/input_hal/`: Converts touch gestures or physical buttons into abstract `arahin_kilas_signal_t` events.
- `components/ble_arahin/`: NimBLE GATT server, binary packet decoder, producer-side coalescing mailboxes, and OTA/map-sync/trip-sync transfer handlers.
- `components/map_store/`: Manages `.akt` vector tiles on FATFS, the active `.akr` route in RAM, offline PSRAM A* rerouting, and `.atp` offline trip logs.
- `components/gps_hal/` and `components/imu_hal/`: Optional onboard LC76G GNSS reader and QMI8658 6-axis gyro/accelerometer heading fusion + motion wake.
- `components/hud_ui/`: Four screens (Standby, Navigation HUD, Tele Dash, Options) plus Explore pan/zoom mode and edge-ring feedback.

## 3. On-Board Storage Layout

The board mounts one FATFS root: MicroSD (`/sd`) when a card is inserted, or internal flash (`/spiflash`, 13.12 MB on 16 MB ESP32-S3 boards).

```text
/sd  (or /spiflash fallback)
├── /maps/    Cached .akt vector map packs (LRU eviction keeps flash headroom)
└── /trips/   Offline recorded .atp ride logs (FIFO cap: 2 MB flash / 64 MB SD)
```

The active `.akr` route lives in RAM (PSRAM on ESP32-S3) and is cleared when a ride ends or the route is removed, while `.akt` map tiles persist across reboots so familiar areas load without re-syncing.

## 4. Multi-Board Safety

Optional hardware features are guarded at compile time (`BOARD_HAS_TOUCH`, `BOARD_HAS_IMU`, `BOARD_HAS_GPS`, `BOARD_DISP_COLOR_MODE`, `BOARD_DISPLAY_WIDTH/HEIGHT`). Smaller targets such as ESP32-C3 TFT or 1-bit monochrome OLED boards compile cleanly without PSRAM, IMU, or GPS code.
