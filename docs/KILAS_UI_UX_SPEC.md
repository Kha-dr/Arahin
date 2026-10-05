# Kilas HUD: UI/UX Specification & Interaction Architecture

> **Arahin Kilas Smart Motorcycle HUD**  
> Circular Display: **GC9A01 240×240 IPS Double-Buffered TFT**  
> Companion App: **Arahin PWA (SvelteKit + TypeScript + Web Bluetooth)**

---

## 📱 1. Screen Architecture & State Hierarchy

The Kilas HUD firmware implements a hierarchical state machine across two core operating domains: **Tethered Mode** (connected to Phone via BLE) and **Standalone Mode** (autonomous operation with internal 10Hz GNSS).

```
                            [ COLD BOOT ]
                                  │
                                  ▼
                         ┌─────────────────┐
                         │   BOOT SPLASH   │ (2.5s Arahin Logo)
                         └────────┬────────┘
                                  │
                                  ▼
┌────────────────────────────────────────────────────────────────────────┐
│                        STANDBY / PAIRING STATE                         │
│                                                                        │
│  ╭───────────────────────╮                     ╭────────────────────╮  │
│  │   [QR / PAIRING]      │   Swipe Up / Dial   │ [OFFLINE TRACKS]   │  │
│  │   Scan to Connect     │ ◄─────────────────► │ 1. Bromo Trail     │  │
│  │   Waiting for Phone   │                     │ [● REC] New Ride   │  │
│  ╰───────────────────────╯                     ╰────────────────────╯  │
└────────────────────────────────────┬───────────────────────────────────┘
                                     │ BLE Connect Event
                                     ▼
┌────────────────────────────────────────────────────────────────────────┐
│                          TETHERED RIDE STATE                           │
│                                                                        │
│  ╭───────────────────────╮                     ╭────────────────────╮  │
│  │ 1. 3D VECTOR HUD      │    Swipe Up / Down  │ 2. DASHBOARD (2x2) │  │
│  │  • Real-time Polyline │ ◄─────────────────► │  • Big Speedo      │  │
│  │  • Horizon & Compass  │                     │  • Dual Battery    │  │
│  │  • TBT Distance       │                     │  • Trip, Time, Accu│  │
│  ╰───────────────────────╯                     ╰─────────┬──────────╯  │
│                                                          │ Swipe Up    │
│                                                          ▼             │
│                                                ╭────────────────────╮  │
│                                                │ 3. OPTIONS MENU    │  │
│                                                │  • Brightness      │  │
│                                                │  • Unpair BLE      │  │
│                                                │  • Reset & Wipe ──►│──┼─► [RESET SUBMENU]
│                                                │  • About & Legal──►│──┼─► [ABOUT SCREEN]
│                                                ╰────────────────────╯  │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 🎨 2. Screen Specifications & Layouts

### 2.1. Standby & Offline Track Selector (Disconnected)

```
        [ STANDBY PAIRING ]                       [ SELECT OFFLINE TRACK ]
      ╭───────────────────────╮                 ╭───────────────────────╮
   .-'      KILAS ARAHIN       '-.           .-'      SELECT TRACK       '-.
 .'                               '.       .'                               '.
 │          ┌─────────┐           │        │   ┌─────────────────────────┐   │
 │          │ █ ▄ █ ▄ │           │ Swipe  │   │ 1. BROMO FOREST  14.2km │   │
 │          │ ▄ █ ▄ █ │           │   Up   │   │ 2. MERAPI LOOP   28.5km │   │
 │          └─────────┘           │ ─────► │   │ 3. SENTUL TRAIL   8.7km │   │
 │       Scan to Connect          │        │   │ [● REC] NEW RIDE (IDLE) │   │
 '.                               .'       '.  └─────────────────────────┘  .'
   '- [▲ SWIPE UP: OFFLINE TRACKS]-'         '-     [ CLICK TO START ]    -'
      ╰───────────────────────╯                 ╰───────────────────────╯
```

- **Standby Pairing Screen**: Displays the pairing QR code and animated connection spinner. The bottom pill affordance indicates that offline GPX tracks are accessible even without a phone.
- **Select Offline Track**: Lists stored tracks from `/tracks/` on the ESP32's LittleFS flash partition. Selecting an item activates the internal 10Hz GNSS follower. Option 4 initiates independent background ride logging (`/logs/ride_<timestamp>.bin`).

---

### 2.2. Tethered 3-Screen Carousel (Connected)

```
       [ 1. 3D VECTOR HUD ]                       [ 2. TELEMETRY DASH ]
     ╭───────────────────────╮                 ╭───────────────────────╮
  .-'    12:45   GPS: 10Hz    '-.           .-'   12:45  PH:85% HUD:92% '-.
.'          ▲ N 045°             '.       .'      ─────────────────      '.
│                                 │       │                               │
│           /   \                 │       │              78               │
│          /  ▲  \   Turn Right   │Swipe  │             KM/H              │
│         /   │   \    180m       │  Up   │   TRIP DIST       RIDE TIME   │
│        /    │    \              │ ────► │    14.2 km         00:24:18   │
│       /     │     \             │       │   ACCU VOLT       AVG SPEED   │
│      /      │      \            │       │    13.8 V          62 km/h    │
'.    /       │       \          .'       '.                             .'
  '-   [ ▲ DASHBOARD ]         -'           '-      [ ▲ OPTIONS ]      -'
     ╰───────────────────────╯                 ╰───────────────────────╯
                                                           │ Swipe Up
                                                           ▼
                                                  [ 3. OPTIONS SCREEN ]
                                               ╭───────────────────────╮
                                            .-'         OPTIONS         '-.
                                          .'                               '.
                                          │   ┌─────────────────────────┐   │
                                          │   │ ☀️ BRIGHTNESS      100% │   │
                                          │   │ 🔌 UNPAIR BLE           │   │
                                          │   │ ⚠️ RESET & WIPE      ►  │   │
                                          │   │ ℹ️ ABOUT & LEGAL     ►  │   │
                                          │   └─────────────────────────┘   │
                                          '.                               .'
                                            '-     [ CLICK TO SELECT ]    -'
                                               ╰───────────────────────╯
```

#### A. Screen 1: 3D Perspective Vector HUD
- **Real-Time 3D Polyline**: True prospective projection ($Y=154$ origin offset) with vanishing-point depth convergence and alpha distance fading.
- **Dynamic Compass Ring**: Outer bezel with compass ticks (N, E, S, W, and 45° marks) rotating smoothly against the rider's heading.
- **Maneuver Overlay**: Turn direction icon, distance countdown, street name, and speed limit.
- **Top Bar**: Current time and GNSS fix/satellite health.

#### B. Screen 2: 2x2 Telemetry Dashboard
- **Dual Battery Readout**: Live phone battery (`PH:XX%`) and HUD onboard battery (`HUD:XX%`) in the top status bar.
- **Central Speedometer**: High-contrast, large-format font (Font 6) with accent unit label (`KM/H`).
- **2x2 Metric Grid**:
  - **Trip Distance**: Total distance in kilometers (e.g. `14.2 km`).
  - **Ride Time**: Elapsed session time (`HH:MM:SS`).
  - **Accu Voltage**: Real-time 12V motorcycle battery monitoring (e.g. `13.8 V`).
  - **Average Speed**: Moving average speed (`km/h`).

#### C. Screen 3: Options Menu & Submenus
- **Brightness**: 4-step toggle (`25% ➔ 50% ➔ 75% ➔ 100%`) via hardware PWM (`LEDC`).
- **Unpair BLE**: Gracefully terminates connection and returns to Standby QR code.
- **Reset Submenu**:
  1. `Reset Trip Only`: Resets trip distance and elapsed timer.
  2. `Wipe GPX Tracks`: Clears cached tracks in `/tracks/`.
  3. `Full Factory Reset`: Erases all flash partitions, resets BLE pairing bonds, and restarts device.
- **About Screen**: Displays hardware revision (`ESP32-S3-A9F2`), firmware version (`v1.4.0 OTA Pro`), GNSS engine status, and legal copyright.

---

## 🎛️ 3. Input & Control Mapping

The interface supports three input methods: **Capacitive Touchscreen**, **Rotary Dial Encoder**, and **Handlebar Switchbox**.

| Input Event | Standby / Pairing | 3D Vector HUD | Telemetry Dash | Options Menu | Reset / About Submenu |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Swipe Up** | Open Offline Tracks | Switch to Dashboard | Open Options | Scroll Down | Cursor Down |
| **Swipe Down** | — | — | Return to 3D HUD | Return to Dash | Return to Options |
| **Tap / Click** | Toggle Focus | Look-Ahead Mode | Reset Short Trip | Select Option | Confirm Selection |
| **Dial Rotate Right** | Highlight Next Track | Look-Ahead Forward | — | Highlight Next Item | Move Cursor Down |
| **Dial Rotate Left** | Highlight Prev Track | Look-Ahead Back | — | Highlight Prev Item | Move Cursor Up |
| **Dial Push** | Start Track / Rec | Toggle 3D / North-Up | Cycle Metric View | Enter Submenu / Exec | Execute Action |

---

## 🌈 4. Visual Design System & Color Themes

Kilas HUD supports 5 themes optimized for outdoor ambient lighting conditions:

| Opcode | Theme Name | Background | Primary Accent | Secondary Ticks | Road Fill | Optimal Use Case |
| :---: | :--- | :---: | :---: | :---: | :---: | :--- |
| `0x01` | **Neon Cyberpunk** | `#080B10` | `#00F0FF` (Cyan) | `#1E3A5F` (Steel) | `#003366` | Night riding, high-tech aesthetics |
| `0x02` | **Minimalist Mono** | `#000000` | `#FFFFFF` (White) | `#555555` (Gray) | `#222222` | Maximum contrast, OLED power saving |
| `0x03` | **Solar Amber** | `#0C0800` | `#FFAA00` (Amber) | `#4E3600` (Gold) | `#332200` | Heavy rain, dense fog, glare reduction |
| `0x04` | **Forest Green** | `#040C06` | `#00FF66` (Neon) | `#0E3B1C` (Pine) | `#002B11` | Off-road trail riding & enduro |
| `0x05` | **Stealth Crimson** | `#0C0202` | `#FF2A2A` (Red) | `#4A0E0E` (Wine) | `#2B0000` | Dark night riding (preserves night vision) |

---

## 📁 5. Storage & Naming Architecture

### 5.1. Uploaded GPX Tracks (`/tracks/`)
- **Metadata Extraction**: Parsed by [`GpxParser.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/engine/GpxParser.ts) from XML tags (`<trk><name>`, `<rte><name>`, or `<metadata><name>`).
- **Fallback Rule**: Sanitizes raw file basename without `.gpx` (e.g. `bromo_loop_2026.gpx` $\rightarrow$ `"Bromo Loop 2026"`).
- **BLE Transfer**: Transmitted via Opcode `0xFD` inside the 42-byte `SavedRouteHeader` struct (`char name[32]`).
- **Hardware Storage**: Saved in SPI Flash as `/tracks/track_<routeId>.bin`.

### 5.2. Onboard Recorded Ride Logs (`/logs/`)
- **Hardware Creation**: Generated by [`GpsLogger.cpp`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/GpsLogger.cpp) as `/logs/ride_<unixTimestamp>.bin`.
- **PWA Sync**: Transferred in 128-byte binary chunks via Opcode `0xFE` and stored in IndexedDB as `esp32_ride_<unixTimestamp>.bin`.
- **UI Presentation**: Displayed in the companion app as formatted local time: `Ride • Oct 5, 2026, 14:28 (14.2 km, 482 pts)`.
- **Strava / GPX Export**: Serialized as standard XML file: `Arahin_Ride_YYYY-MM-DD_HHMM.gpx`.

---

## ⚡ 6. Companion PWA Integration & Mirroring

The Arahin Web PWA (`src/lib/components/HudCanvas.svelte`) provides pixel-accurate simulation and mirroring of the GC9A01 circular display:

1. **Circular Bezel Clipping**: CSS `clip-path: circle(50%)` with simulated hardware bezel ticks.
2. **Real-Time BLE Telemetry Sync**: 1Hz bidirectional sync of phone battery, HUD battery, GPS speed, motorcycle accumulator voltage, and route vectors.
3. **Offline Storage Cache**: IndexedDB multi-store architecture with FIFO recycling (preserving favorites and unsynced logs).
4. **Standalone Route Push & Pull**: Two-way synchronization of planned routes to the HUD and recorded rides from the HUD.
