# Kilas HUD: UI/UX Specification & Interaction Architecture

> **Arahin Kilas Motorcycle HUD**  
> Firmware: **ESP-IDF v5.3 + LVGL v9** (Multi-Board: `waveshare_s3_amoled_175` 466×466 AMOLED, `gc9a01_round` 240×240 IPS, and future budget targets)  
> Companion App: **Arahin PWA (SvelteKit 5 + TypeScript + Web Bluetooth)**

---

## 1. 4-Screen Architecture & State Transitions

The firmware implements a clean 4-screen state machine split into **Disconnected** and **Connected (Tethered)** states, with capability-driven screens (e.g., Standalone GPS Bike Dash is available only when `BOARD_HAS_GNSS=1`).

```mermaid
stateDiagram-v2
    state "Disconnected" as Disc {
        [*] --> StandbyQR: Boot
        StandbyQR --> StandaloneDash: Swipe / Nav (BOARD_HAS_GNSS)
        StandaloneDash --> StandbyQR: Swipe / Nav
        StandbyQR --> OptionsDisc: Swipe / Nav
        StandaloneDash --> OptionsDisc: Swipe / Nav
        OptionsDisc --> StandbyQR: Back / Exit
    }

    state "Connected (BLE)" as Conn {
        [*] --> Hud3D: BLE Connected
        Hud3D --> BikeDash: Swipe / Toggle
        BikeDash --> Hud3D: Swipe / Toggle
        BikeDash --> OptionsConn: Swipe / Nav
        OptionsConn --> BikeDash: Back / Exit
        Hud3D --> LookAhead: Tap / Scrub (Modal)
        LookAhead --> Hud3D: Tap / Exit
    }

    Disc --> Conn: BLE Connect
    Conn --> Disc: BLE Disconnect / 0x0D
```

---

## 2. Screen Specifications

### 2.1. Disconnected Flow

1. **Standby Pairing QR**
   - Header: **`KILAS ARAHIN`**.
   - Center: High-contrast scannable **QR code** (links directly to the Arahin PWA) with clean quiet zone.
   - Footer: **`BLE: Arahin-HUD`** status label and subtle navigation hint.
2. **Standalone GPS Bike Dash** *(only on `BOARD_HAS_GNSS=1` boards, e.g. `waveshare_s3_amoled_175`)*
   - Uses onboard UART GNSS (`gnss_hal`) without a phone connected.
   - Displays live GPS speed, satellite/fix status, elapsed ride time, and trip distance using the Bike Computer Dash layout.
3. **Options**
   - Accessible while disconnected so riders can adjust Brightness, Theme, Rotation, or view About before pairing.

---

### 2.2. Connected (Tethered) Flow

#### Screen 1: 3D Vector HUD (`ui_hud`)
- **Route Mode**:
  - Real-time 3D perspective centerline polyline (Section A) and optional OSM cross-street intersections (Section B).
  - Top/bottom dockable **Turn-by-Turn (TBT)** maneuver icon, distance countdown, and street label (position configurable via Options → TBT Dock).
  - Live speed readout and heading compass strip.
- **Off-Road Compass Mode**:
  - Activates when riding without a turn-by-turn route.
  - Displays heading compass ring plus a **sky-blue dashed breadcrumb trail** showing the rider's recent path / backtrack vector.
- **Amber Modal Look-Ahead**:
  - Entered on demand to preview upcoming curves and intersections along the route.
  - Switches the HUD chrome into a high-visibility **amber modal state** and **hides TBT and compass overlays** so the full viewport is dedicated to the scrubbed 3D road geometry and look-ahead distance indicator.

#### Screen 2: Bike Computer Dash (`ui_dash`)
- **Spread Header**: Balanced top status arc with clock/time, BLE/GNSS state, and battery telemetry.
- **Outer Bezel Ticks**: Radial tick ring around the circular display perimeter for instant speed/cadence visual framing.
- **Primary Readout**:
  - **96px Speed** display when riding / speed telemetry is active.
  - **68px Standby Clock** fallback when stationary/idle with no active speed stream.
- **Lower Metrics**: Trip distance (`km`) and elapsed ride time (`HH:MM:SS`).

#### Screen 3: Options (`ui_options`)
Capability-driven menu — only items supported by the active board and connection state are shown:
- **TBT Dock**: Switch TBT banner placement (Top / Bottom) on the 3D HUD.
- **Brightness**: Stepped display brightness control via `display_hal`.
- **Theme**: Cycle optical color themes (Neon Cyan, Minimalist Mono, Solar Amber, Forest Green, Stealth Crimson).
- **Rotation**: Cycle display orientation (**0° / 90° / 180° / 270°**) for any handlebar mounting angle (uses hardware MADCTL or `BOARD_DISP_SW_ROTATE` per board).
- **BLE Link**: Intentional disconnect when connected — sends upstream signal `0x0D` so the PWA drops the session cleanly without fighting to auto-reconnect, returning the HUD to Standby Pairing QR.
- **About**: Board ID, display resolution, firmware version, and capability summary.

---

## 3. Per-View Contained Input Map

Board-specific drivers in `boards/<id>/board.c` emit abstract `arahin_kilas_signal_t` events into `input_hal`, which routes them strictly within the active view so gestures never bleed across screens.

### 3.1. Capacitive Touch (2:1 Cardinal Axis Lock)
Touch gestures enforce a **2:1 cardinal axis lock** (`|dx| >= 2*|dy|` for horizontal, `|dy| >= 2*|dx|` for vertical) to reject diagonal thumb-jostle on bumpy handlebars.

| Gesture | Standby QR | 3D Vector HUD | Look-Ahead (Modal) | Bike Computer Dash | Options |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Swipe Left / Right** | Cycle Standby ↔ Standalone Dash ↔ Options | Toggle HUD ↔ Bike Dash | Scrub Look-Ahead back / forward | Toggle Bike Dash ↔ HUD / Options | Adjust value / Navigate back |
| **Swipe Up / Down** | Cycle disconnected views | Scrub / Secondary view action | Adjust Look-Ahead range | Open Options / Return to HUD | Scroll menu items up / down |
| **Single Tap** | Wake / Focus | Toggle Look-Ahead modal | Exit Look-Ahead modal | Reset / Cycle secondary metric | Activate / cycle selected option |

### 3.2. 1-Button BOOT Mapping (Non-Touch Boards, e.g. `gc9a01_round`)

| Action | Standby QR | 3D Vector HUD | Look-Ahead (Modal) | Bike Computer Dash | Options |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Short Press** | Next disconnected screen | Toggle Look-Ahead / Step | Step Look-Ahead forward | Next screen (HUD ↔ Dash ↔ Options) | Highlight next item |
| **Double Press** | Open Options | Switch HUD ↔ Bike Dash | Exit Look-Ahead | Return to 3D HUD | Activate / cycle selected item |
| **Long Press** | Display-Off Sleep | Open Options / Sleep | Exit Look-Ahead | Open Options | Exit Options |

---

## 4. Display-Off Activity Sleep

To protect AMOLED panels from burn-in and conserve power during stops without breaking development or ride sessions:
- **Inactivity / Manual Sleep**: Turns off the display panel (`display_hal` sleep/panel-off) while keeping **USB-JTAG**, **touch / button wake interrupts**, and the **BLE GATT connection** alive.
- **Instant Wake**: Any touch gesture, button press, or incoming active navigation event immediately restores the panel to the active screen with zero BLE re-pairing delay.

---

## 5. Visual Design System & Color Themes

| Opcode (`0xFF 0x02`) | Theme | Primary Accent | Best Use Case |
| :---: | :--- | :---: | :--- |
| `0x01` | **Neon Cyan** | `#00F0FF` | Night riding, high-contrast urban streets |
| `0x02` | **Minimalist Mono** | `#FFFFFF` | Direct sunlight legibility, lowest AMOLED draw |
| `0x03` | **Solar Amber** | `#FFAA00` | Rain, fog, glare reduction (also used for Look-Ahead modal) |
| `0x04` | **Forest Green** | `#00FF66` | Off-road / trail riding |
| `0x05` | **Stealth Crimson** | `#FF2A2A` | Pitch-dark rural riding (preserves night vision) |

---

## 6. Companion PWA Mirroring

The PWA's `src/lib/components/HudCanvas.svelte` mirrors the HUD layout, theme, TBT dock, and Look-Ahead state in real time over Web Bluetooth (`0xFF 0x01..0x07`), allowing riders to configure and preview the display from their phone before riding.
