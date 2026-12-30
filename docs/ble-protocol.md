# BLE Protocol

Kilas Arahin uses Bluetooth Low Energy (NimBLE) with a single custom GATT service. The protocol is designed to keep radio traffic small so battery drain stays low and updates still get through on noisy connections.

## Why BLE Traffic Stays Low

1. **The board draws the map locally**: The phone never sends bitmaps or screen frames. Vector road tiles (`.akt`) are synced once and cached on the board's flash or MicroSD card. While riding, the phone only sends your position, heading, zoom, and turn-by-turn text.
2. **Delta and token compression**: Turn-by-turn packets only include fields that changed (for example, just the distance countdown). Common street prefixes (`Jl.`, `Jalan`, `St`, `Ave`, `Rd`, `Gg.`, `Blvd`, `Tol`) are encoded as single-byte tokens (`0xE0..0xE7`).
3. **Producer-side coalescing**: On the ESP32, high-frequency updates (`NAV_UPDATE`, `MAP_POSE`, `HUD_VIEW`, `TELEMETRY_SYNC`) write into latest-wins mailboxes instead of piling up in the event queue. If LVGL is busy drawing a frame, older poses are replaced in place so the board always renders the newest position.
4. **Local 30 FPS interpolation**: Even when BLE pose updates arrive at 5 to 20 Hz, the board smoothly interpolates position and heading between packets.

## GATT Service and Characteristics

- **Advertised Name**: Per-board from `boards.json` (for example `Kilas Arahin 1.75`, configurable via `BOARD_BLE_NAME`).
- **Service UUID**: `19b10000-e8f2-537e-4f6c-d104768a1214`

| Characteristic | UUID | Direction | Purpose |
| :--- | :--- | :--- | :--- |
| Combined Nav | `19b10001-e8f2-537e-4f6c-d104768a1214` | Phone -> Board | Turn-by-turn maneuver, distance, lane mask, street name, and optional intersection branches. |
| Control | `19b10005-e8f2-537e-4f6c-d104768a1214` | Bidirectional (Write + Notify) | Settings, live pose, telemetry, hardware descriptor (`0xAA`), board input signals (`0xBB`), and board telemetry (`0xBC`). |
| OTA | `19b10006-e8f2-537e-4f6c-d104768a1214` | Bidirectional | Chunked BLE firmware updates with SHA-256 verification. |
| Map & Trip Sync | `19b10007-e8f2-537e-4f6c-d104768a1214` | Bidirectional | Chunked `.akt` tile sync, `.akr` active route upload, storage stats, and `.atp` offline trip downloads. |

## Control Frame Summary (`19b10005-...`)

### Board -> Phone (Notifications)

- `0xAA` **Hardware Descriptor** (11 bytes): Sent on connect so the web app adapts to the board's resolution, shape, firmware version, and capability flags (color, brightness, rotation, animation, touch, smooth fade, map store).
- `0xBB` **Kilas Signal**: User actions triggered on the board (toggle TBT banner, recenter GPS, switch screen, explore scrub, set zoom `0x0E`, toggle recording `0x0A`, intentional disconnect `0x0D`, manual reroute request `0x10`).
- `0xBC` **Board Telemetry**: Battery level, storage backend and usage, and sensor status.

### Phone -> Board (`0xFF <opcode> ...`)

| Opcode | Name | Payload |
| :--- | :--- | :--- |
| `0x01` | Brightness | Backlight percentage (`0..100`). |
| `0x02` | Theme | Accent theme ID (`1..6`: White, Cyan, Amber, Emerald, Mono, Pink). |
| `0x03` | Road Width | Base road width in wire pixels. |
| `0x04` | Screen Geom | Display shape/dimension hint (ignored by fixed-panel boards). |
| `0x05` | Telemetry Sync | Phone battery, speed, trip distance, elapsed time, vehicle voltage, and clock. |
| `0x06` | HUD View | Rider Y ratio, arrow size, flags (3D, rotation, banner visibility), heading, tilt angle, and TBT banner height (`15..35%`). |
| `0x07` | Mode State | Dashboard mode (HUD / Tele Dash / Options), nav mode (Route / Compass), destination bearing, distance, and name. |
| `0x08` | Map Pose | Latitude (`int32 e7`), longitude (`int32 e7`), heading, zoom scale (`px/100m`), and flat-map flag. |
| `0x09` | Auto-Reroute | Unified auto-reroute toggle (`0` or `1`). |
