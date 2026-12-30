# Arahin

Arahin is a motorcycle navigation web app paired with **Kilas Arahin**, an ESP32 handlebar HUD firmware.

You plan a route in the browser (no app store install), sync compact vector map tiles and route data over Bluetooth LE, and ride. Because the board stores tiles and routes locally and supports an onboard GPS module (LC76G) plus 6-axis IMU (QMI8658), BLE traffic stays tiny while riding and the display keeps working even if your phone connection drops or you leave the phone in your pocket.

- **Web App**: [https://arahin.khadr.dev](https://arahin.khadr.dev)
- **Web Flasher**: [https://arahin.khadr.dev/flash](https://arahin.khadr.dev/flash)

## What It Does

- **Onboard GPS and IMU support**: Boards with an LC76G GNSS module and QMI8658 IMU track position, speed, and heading on their own. Gyro heading fuses with GPS so turns rotate smoothly without 1 Hz GPS lag, and rides can be recorded offline to flash or MicroSD.
- **Low BLE bandwidth**: Instead of streaming images or full map frames over Bluetooth, the phone syncs compact `.akt` vector tiles once and sends tiny pose, turn-by-turn, and control packets. The ESP32 projects and renders the 2D/3D map locally.
- **Works with weak or no connection**: Cached tiles stay on the board's flash or MicroSD card. If the phone disconnects or signal drops, the board continues rendering the map, tracking position via onboard GPS, detecting off-route turns, and rerouting locally on stored tiles.
- **Browser Web Serial flasher (`/flash`)**: Flash official releases, rolling previews, or custom `.bin` files over USB directly from Chrome or Edge. Before writing flash, `/flash` checks the ESP32 image header, chip ID, partition table size, physical flash capacity, and rejects app-only OTA binaries at `0x0`.
- **Multi-board firmware**: Core UI and protocol code stay separate from display and input drivers so round AMOLED, TFT, and small monochrome OLED boards share one codebase.

## Documentation

Each guide covers one part of the system:

- [Architecture](docs/architecture.md): How the web app, ESP32 firmware, board HALs, and storage fit together.
- [BLE Protocol](docs/ble-protocol.md): GATT service, characteristics, control opcodes, and why link traffic stays low.
- [Routing](docs/routing.md): Online providers (OSRM, BRouter, Google Routes BYOK), offline A* routing, overpass/underpass elevation, and off-route rerouting.
- [Online and Offline Modes](docs/online-offline.md): What runs on the phone, what runs on the board, and how standalone GPS and trip recording work.
- [Supported Boards](hardware/esp32/BOARDS.md): Hardware profiles, pins, and capabilities.

## Quick Start

### Web App (SvelteKit 5)

Requires Node.js 20+ and npm.

```bash
git clone https://github.com/Kha-dr/Arahin.git
cd Arahin
npm install
npm run dev
```

Open the local URL in Chrome or Edge (Web Bluetooth and Web Serial require Chromium-based browsers).

```bash
npm run check   # Svelte and TypeScript checks
npm test        # Unit tests
npm run build   # Production static build
```

### Firmware (ESP-IDF v5.3.1)

You can flash prebuilt binaries from [arahin.khadr.dev/flash](https://arahin.khadr.dev/flash) without installing a local toolchain. To build locally with Docker:

```bash
docker run --rm -v "$PWD:/project" -w /project/hardware/esp32 espressif/idf:v5.3.1 \
  python3 package_firmware.py --board waveshare_s3_amoled_175 --build --sync-web
```

### Current Primary Target

| Board ID | MCU | Display | Sensors / Input | BLE Name |
| :--- | :--- | :--- | :--- | :--- |
| `waveshare_s3_amoled_175` | ESP32-S3 | 1.75" 466x466 CO5300 QSPI AMOLED | CST9217 touch, AXP2101 PMU, QMI8658 IMU, optional LC76G GNSS | `Kilas Arahin 1.75` |

Planned profiles (`esp32_cyd_28`, `esp32_c3_round_240`, `esp32_c3_oled_130`, `esp32_c3_oled_042`) are defined in [hardware/esp32/boards/boards.json](hardware/esp32/boards/boards.json).

## License

Copyright (c) 2025-2026 khadr.dev. Dual-licensed by directory:

- Firmware (`hardware/esp32/`): GPL-3.0 ([hardware/esp32/LICENSE](hardware/esp32/LICENSE))
- Web app and flasher (`src/`, `static/`): AGPL-3.0 ([src/LICENSE](src/LICENSE))
- Docs and visual assets (`docs/`, `README.md`, `*.md`): CC BY-NC-SA 4.0 ([docs/LICENSE](docs/LICENSE))
- Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

See [LICENSE](LICENSE) for full terms and commercial licensing contact, and [CONTRIBUTING.md](CONTRIBUTING.md) for board-profile vs. core contribution terms.
