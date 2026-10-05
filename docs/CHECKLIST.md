# Arahin: Master Implementation & Production Checklist

This document is the **single source of truth master checklist** consolidating all architectural plans, hardware security provisioning, motorcycle reliability engineering, PWA gating, and CapacitorJS native app publishing for the **Arahin HUD Ecosystem**.

---

## 🚦 Phase 1: Core Navigation & Web Backend Infrastructure (Status: COMPLETE ✅)

- [x] **Sliding-Window API Rate Limiter** ([`RateLimiter.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/server/RateLimiter.ts))
  - [x] Protect `/api/route` (30 req/min per IP)
  - [x] Protect `/api/geocode` (40 req/min per IP)
  - [x] Protect `/api/reverse-geocode` (60 req/min per IP)
  - [x] HTTP 429 responses with `Retry-After` and `X-RateLimit-*` headers
- [x] **Fetch Timeouts & Failover Resilience** ([`RoutesService.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/services/RoutesService.ts))
  - [x] 8s timeout on Google Routes v2 / OSRM server routing with fallback
  - [x] 5s timeout on geocoding & reverse geocoding
  - [x] 4s timeout on road intersection graph extraction
- [x] **3D Perspective Projection Engine** ([`SpatialTransformationEngine.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/engine/SpatialTransformationEngine.ts))
  - [x] True 3D perspective with forward look-ahead ($Y=154$ base offset)
  - [x] Horizon depth convergence & distance alpha fade
  - [x] Real OSM intersection branches (cross-street bearing projection)
- [x] **BLE Packet Protocol & Compression** ([`BlePacketProtocol.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/engine/BlePacketProtocol.ts))
  - [x] 4-bit nibble delta compression (50% vector reduction)
  - [x] TBT Delta compression (2–3 bytes for distance countdown updates)
  - [x] Combined frame packing ($< 30\text{ bytes}$ per frame)
  - [x] Spatial deadband jitter suppression ($1.5\text{ m}, 2^\circ$)
- [x] **Smart Start-Point & Multi-Stop Waypoint Resolution** ([`spatialStore.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/stores/spatialStore.ts))
  - [x] Offset $\le 100\text{m}$: Starts directly from GPS (prevents parking lot loops)
  - [x] Offset $> 100\text{m}$: Automatically inserts shared start location as Stop 1 (Waypoint)
  - [x] Progressively filters out visited waypoints during background auto-rerouting
- [x] **Automated Test Coverage**: **82/82 unit tests passing** across 20 test suites; **0 errors/0 warnings** in `svelte-check`.

---

## 🌲 Phase 1.5: Kilas Standalone Mode, 3-Screen Carousel, Options & Adaptive Logging

_(Full Architectural Spec: [`docs/KILAS_UI_UX_SPEC.md`](file:///C:/Users/abdka/Development/Arahin/docs/KILAS_UI_UX_SPEC.md))_

### 📦 Phase 1.5A: ESP32 3-Screen Carousel & Options UI (Status: COMPLETE ✅)

- [x] **Standby Screen Affordance** ([`HudRenderer.cpp`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/HudRenderer.cpp)):
  - [x] Add touch affordance badge `[▲ SWIPE UP: OFFLINE TRACKS]` and pulsing indicator on Standby/Pairing screen.
- [x] **Telemetry Dashboard Dual Battery** ([`HudRenderer.cpp`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/HudRenderer.cpp), [`PacketParser.h`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/PacketParser.h), [`spatialStore.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/stores/spatialStore.ts)):
  - [x] Update status bar with Phone Battery (`📱 XX%`) & Kilas HUD Battery (`🔋 XX%`).
  - [x] Add swipe up hint: `[▲ OPTIONS]`.
- [x] **Dedicated Options Screen & Sub-Menus** ([`HudRenderer.cpp`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/HudRenderer.cpp), [`HudRenderer.h`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/HudRenderer.h)):
  - [x] Implement `renderOptionsScreen()` (accessible only via Swipe Up from Dashboard).
  - [x] `☀️ BRIGHTNESS`: Stepped cycle (`25% ➔ 50% ➔ 75% ➔ 100%`).
  - [x] `🔌 UNPAIR BLE`: Drops active connection and returns to Standby QR screen.
  - [x] `⚠️ RESET & WIPE`: Sub-menu for:
    - [x] `1. Reset Trip Only` (Zeroes distance & timer).
    - [x] `2. Wipe All GPX Tracks` (Clears `/tracks/` SPI flash partition).
    - [x] `3. Full Factory Reset` (Wipes tracks, logs, paired bonds, reboots).
  - [x] `ℹ️ ABOUT & LEGAL`: Model name, firmware version (`v1.4.0`), hardware ID, GNSS engine status, proprietary notice.
- [x] **Input & Gesture Bus Mapping** ([`KilasArahin.cpp`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/KilasArahin.cpp), [`KilasTouch.h`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/inputs/KilasTouch.h), [`KilasSignals.h`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/KilasSignals.h), [`KilasRotaryEncoder.h`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/inputs/KilasRotaryEncoder.h)):
  - [x] Wire 3-screen vertical carousel (`HUD ↔ Dash ↔ Options`).
  - [x] Support touch gestures (Swipe Up/Down, Single Tap), rotary dial (Turn to highlight, Click to select), and physical buttons.

---

### 📦 Phase 1.5B: Adaptive Deadband GPS Logger & Storage Engine (Status: COMPLETE ✅)

- [x] **Zero-Dependency GPX File Import** ([`RoutesService.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/services/RoutesService.ts), [`GpxParser.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/engine/GpxParser.ts))
  - [x] 15-line native browser `DOMParser` extracts `<trkpt>` track coordinates into 3D HUD vectors
  - [x] File picker `[📂 GPX]` in search bar ([`DestinationSearch.svelte`](file:///C:/Users/abdka/Development/Arahin/src/lib/components/DestinationSearch.svelte))
- [x] **Off-Road Trail Breadcrumbs & Snail-Trail Backtrack** ([`spatialStore.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/stores/spatialStore.ts))
  - [x] Drops live GPS breadcrumb points every 5–10m in trail/off-road mode
  - [x] 1-tap `backtrackTrail()` action to reverse breadcrumb path and guide rider safely out of trails
  - [x] 1-tap `handleExportGpx` on active routes & trails ([`RouteSummaryCard.svelte`](file:///C:/Users/abdka/Development/Arahin/src/lib/components/RouteSummaryCard.svelte))
- [x] **User-Controlled Onboard GPS Recording Struct** (`hardware/esp32/src/GpsLogger.h`, [`KilasSignals.h`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/KilasSignals.h))
  - [x] Manual `[● REC]` start/stop signal (`0x0A`)
  - [x] 16-byte packed binary struct logged to SPI flash partition (35+ hours capacity, no SD card required)
- [x] **Adaptive Deadband GPS Logging Engine** (`hardware/esp32/src/GpsLogger.cpp`):
  - [x] Filter out stop/idle jitter (drop points when speed $<2\text{ km/h}$ and distance $<3\text{m}$).
  - [x] Filter out straight highway collinear points (skip when heading delta $<3^\circ$ and elapsed time $<10\text{s}$).
  - [x] Trigger log write on curves ($\ge 3^\circ$), speed changes ($\ge 10\text{ km/h}$), or 10s heartbeat.
  - [x] Extends 1 MB flash storage from 35 hours to **~110–150+ hours**.
- [x] **Flash Partition Storage & FIFO Recycling**:
  - [x] LittleFS / raw flash partition management for `/logs/` and `/tracks/`.
  - [x] Auto FIFO ring buffer: overwrites oldest already-synced log when 1 MB partition fills up.

---

### 📦 Phase 1.5C: Standalone On-Device Track Follower Mode (Status: COMPLETE ✅)

- [x] **On-Device Track Selection Menu** (`hardware/esp32/src/KilasArahin.cpp`, [`HudRenderer.cpp`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/src/HudRenderer.cpp)):
  - [x] Scrollable track list rendered on screen (reads `/tracks/` directory).
  - [x] Select track via rotary click, touch tap, or button to start phone-free ride.
- [x] **Autonomous 3D Vector Math on Local GNSS**:
  - [x] Parse onboard GPS UART (NMEA lat/lng/COG).
  - [x] Render 60 FPS heading-up 3D vector polyline and distance countdown with zero phone connection.

---

### 📦 Phase 1.5D: Companion PWA BLE Sync & UI Mirroring (Status: COMPLETE ✅)

- [x] **Track Upload to Device** ([`BlePacketProtocol.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/engine/BlePacketProtocol.ts), [`BleService.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/services/BleService.ts)):
  - [x] Stream pre-baked route polylines ($\le 16\text{ KB}$) from PWA to ESP32 Flash over BLE (`0xFD` Opcode on `CONTROL_CHAR`).
  - [x] 1-tap `[⚡ Sync HUD]` button in Saved Routes modal with percentage progress animation.
- [x] **Fast 2–3s BLE Ride Log Sync** ([`SavedRoutesModal.svelte`](file:///C:/Users/abdka/Development/Arahin/src/lib/components/SavedRoutesModal.svelte), [`OfflineStorageService.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/services/OfflineStorageService.ts)):
  - [x] Query and stream binary log files over BLE MTU bursts (`0xFE` Opcode).
  - [x] Unpack 16-byte structs using `DataView` and store in IndexedDB (`saved_ride_logs` object store).
  - [x] Auto-mark logs as synced on ESP32 flash.
- [x] **PWA UI Mirroring & Export**:
  - [x] Dual-tab modal for Saved Routes & Recorded Ride Logs.
  - [x] 1-tap export to standard `.gpx` XML for Strava / Wikiloc / Google Earth.
  - [x] Mirror Options Screen (`dashboardMode === 'options'`) & dual battery indicators (`📱 Phone %` & `🔋 Kilas %`) in [`HudCanvas.svelte`](file:///C:/Users/abdka/Development/Arahin/src/lib/components/HudCanvas.svelte).
  - [x] Periodic live Telemetry & Battery synchronization (`0xFF 0x05` Opcode).

---

## 🔒 Phase 2: ESP32 Hardware Security & Factory Provisioning

- [ ] **OEM Key Generation & Management** ([`hardware/esp32/SECURITY_AND_FACTORY_PROVISIONING.md`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/SECURITY_AND_FACTORY_PROVISIONING.md))
  - [ ] Generate master RSA-3072 private signing key (`oem_private_key.pem`)
  - [ ] Extract public key digest (`public_key_digest.bin`)
  - [ ] Generate AES-256 Flash Encryption key (`flash_encryption_key.bin`)
  - [ ] Store master keys in secure offline vault (never committed to git)
- [ ] **Factory Provisioning Automation Script** (`hardware/esp32/scripts/provision_factory.py`)
  - [ ] Detect connected ESP32 on USB COM port
  - [ ] Burn `BLOCK_KEY0` with Secure Boot public key digest (read-locked)
  - [ ] Burn `BLOCK_KEY1` with Flash Encryption key (read-locked)
  - [ ] Enable `SECURE_BOOT_EN` (Secure Boot v2 release mode)
  - [ ] Enable `FLASH_CRYPT_CNT` (Flash Encryption release mode)
  - [ ] Configure **Secure Download Mode** (enables USB Web Flashing, blocks `read_flash` memory dumping)
  - [ ] Burn `JTAG_DISABLE` (permanently disable hardware debug pins)
- [ ] **PlatformIO Multi-Target Build Configuration** (`hardware/esp32/platformio.ini`)
  - [ ] `[env:community]`: Plaintext unsigned build for open-source DevKits
  - [ ] `[env:pro]`: Signed and encrypted production binary
- [ ] **Automated CI/CD Firmware Signing**
  - [ ] GitHub Actions / local build script to sign release binaries with `espsecure.py sign_data`

---

## ⚡ Phase 3: Motorcycle Electrical & Physical Hardware Engineering
*(Full Engineering Plan & Custom PCB Specs: [`docs/HARDWARE_PLAN.md`](file:///C:/Users/abdka/Development/Arahin/docs/HARDWARE_PLAN.md))*

- [ ] **Custom 36mm Circular PCB Design & SMT Assembly (Track B - Kilas Pro Hardware)**:
  - [ ] Draw 36mm round 4-layer PCB schematic in KiCAD / EasyEDA matching 1.28" GC9A01 circular bezel
  - [ ] ESP32-S3-WROOM-1-N16R8 module layout with optimized RF antenna clearance
  - [ ] Integrated TI `TPS5430` / `LM5008` 12V $\rightarrow$ 3.3V DC-DC buck converter
  - [ ] Integrated `SMAJ24A` 400W TVS diode & `SS34` reverse-polarity Schottky protection
  - [ ] Precision $100\text{k}\Omega / 10\text{k}\Omega$ ADC voltage divider on `GPIO 1` for 12V accu monitoring
  - [ ] Dedicated 4-pin waterproof M8 aviation connector for external separate 10Hz GNSS module (Beitian BN-220 / Matek SAM-M10Q)
  - [ ] Generate Gerber, drill, BOM, and CPL pick-and-place files for JLCPCB / PCBWay SMT assembly
- [ ] **12V Automotive Transient Surge Protection**
  - [ ] PCB design includes `SMAJ24A` TVS diode across 12V input (clamps 40V–60V stator load-dump spikes)
  - [ ] Reverse polarity protection Schottky diode
  - [ ] Automotive-grade step-down buck converter (TI `LM5008` or `TPS5430`) to 5V/3.3V
  - [ ] 100uF low-ESR electrolytic + ceramic decoupling capacitors
- [ ] **Sunlight Readability & Optics**
  - [ ] Select $\ge 800 - 1000\text{ nit}$ IPS display panel (GC9A01 1.28" Round or ST7789 1.54"/2.0" Square)
  - [ ] Optical bonding: Apply LOCA (Liquid Optical Clear Adhesive) between LCD glass and outer lens (eliminates glare & air-gap fogging)
  - [ ] Anti-reflective / anti-glare tempered top lens
- [ ] **Waterproofing & Condensation Control**
  - [ ] IP67 enclosure seal (ultrasonic weld or silicone O-ring gasket)
  - [ ] Micro Gore-Tex breathable vent membrane installed on bottom casing (equalizes air pressure, stops internal glass fogging)
  - [ ] Conformal coating applied to PCB components for vibration and moisture resistance
- [ ] **Handlebar Mount & Mechanicals**
  - [ ] Vibration-dampened 22mm / 28mm / 32mm handlebar clamp mount
  - [ ] Locking automotive JST-GH or molded waterproof M8 connector for 12V power

---

## 📱 Phase 4: PWA Commercial Two-Tier Gating & BLE OTA

- [ ] **Hardware Descriptor Handshake Gating** ([`BleService.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/services/BleService.ts))
  - [ ] Parse `FeatureFlags` byte from Descriptor packet (`0xAA`) on Bluetooth connection
  - [ ] Set `isProHardware` state dynamically in `spatialStore.ts`
- [ ] **Two-Tier UI & Feature Enforcement** ([`DisplaySettingsModal.svelte`](file:///C:/Users/abdka/Development/Arahin/src/lib/components/DisplaySettingsModal.svelte), [`SavedRoutesModal.svelte`](file:///C:/Users/abdka/Development/Arahin/src/lib/components/SavedRoutesModal.svelte))
  - [ ] **Community Tier (Free / DIY Open Source)**:
    - [ ] Free OSRM routing backend (zero server cost to maintainer)
    - [ ] Default Minimalist Monochrome / White theme
    - [ ] Core 3D perspective route polyline & standard turn-by-turn countdown
    - [ ] Live tethered single-route navigation (phone connected)
    - [ ] Basic digital speedometer & trip distance zeroing
    - [ ] ⚡ **Dual Battery Readout**: Live status bar monitoring for `📱 Phone Battery %` + `🔋 HUD Battery %`
    - [ ] ⚡ **12V Motorcycle Accu Voltage Monitor**: ADC resistor divider support for bike electrical health
    - [ ] 📊 **2x2 Telemetry Dashboard Screen**: Dedicated bike computer carousel screen (Trip Dist, Ride Time, Accu Volts, Avg Speed)
    - [ ] DIY Custom API Key: Input field allowing makers to use their personal Google Maps API key
  - [ ] **Pro Tier (Genuine Kilas Hardware Exclusives)**:
    - [ ] Managed Google Routes v2 with live motorcycle traffic prediction
    - [ ] All 5 Optical Color Themes (Neon Cyberpunk, Solar Amber, Forest Green, Stealth Crimson, Minimalist Mono)
    - [ ] Real OSM road intersection cross-street branches
    - [ ] Scale-Aware Look-Ahead route scrub mode (50m–1500m forward inspection)
    - [ ] 🛰️ **Standalone Phone-Free Trail Follower**: Autonomous 10Hz GNSS vector navigation without phone connection
    - [ ] ⏱️ **Adaptive Deadband GPS Logger**: 110h+ flash ride recording with 1-click Fast BLE Sync (`Opcode 0xFE`) & Strava export
    - [ ] 📁 **Multi-Track On-Device Manager**: LittleFS `/tracks/` storage menu with multi-route BLE upload (`Opcode 0xFD`)
- [ ] **Wireless BLE OTA Updates** (`BleOtaService.ts`)
  - [x] Configure ESP32 dual partition table (`partitions_two_ota.csv`) with `app0` and `app1` fail-safe slots
  - [x] Implement real-time animated OTA progress screen (`HudRenderer::renderOtaScreen`) with safety warnings
  - [x] Implement BLE OTA packet receiver & Arduino `Update.h` integration in `BleGattServer`
  - [ ] PWA version check comparing ESP32 `FwMajor.FwMinor.FwPatch` against `/firmware/manifest.json`
  - [ ] 1-click wireless OTA update flow over Web Bluetooth directly from phone (`BleOtaService.ts`)

---

## 🤖 Phase 5: CapacitorJS Native Apps (Google Play Store & Apple App Store)

- [ ] **Capacitor Core Setup** ([`CAPACITOR_PLAN.md`](file:///C:/Users/abdka/Development/Arahin/CAPACITOR_PLAN.md))
  - [ ] `npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios`
  - [ ] `npx cap add android` & `npx cap add ios`
  - [ ] Configure `capacitor.config.ts` (`appId: "com.arahin.hud"`, `appName: "Arahin HUD"`)
- [ ] **Native Platform Adapter Layer** (`src/lib/services/PlatformAdapter.ts`)
  - [ ] Bridge Web Bluetooth $\leftrightarrow$ `@capacitor-community/bluetooth-le`
  - [ ] Bridge Web Geolocation $\leftrightarrow$ native Google Play `FusedLocationProvider`
- [ ] **Battery Optimization & Android Doze Engineering**
  - [ ] Native Android Foreground Service (`START_STICKY`) with ongoing maneuver notification
  - [ ] One-time Doze mode exemption prompt (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`)
  - [ ] Adaptive GPS rate: 10Hz at $>50\text{km/h}$, 2Hz at city speeds, 0.2Hz when stopped at lights
  - [ ] 512-byte native BLE MTU burst transmission for minimal radio active time
- [ ] **Motorcycle Hardware Hooks**
  - [ ] Intercept `ACTION_MEDIA_BUTTON` / `KeyEvent` signals from Bluetooth headset/handlebar remotes
- [ ] **Dual App Storefront Publishing**
  - [ ] **Google Play Store**:
    - [ ] Target SDK 34/35+ compliance (`FOREGROUND_SERVICE_LOCATION`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`)
    - [ ] In-app prominent background location disclosure modal
    - [ ] Google Play In-App Updates (`@capawesome/capacitor-android-app-update`)
    - [ ] Build and sign Android App Bundle (`.aab`)
  - [ ] **Apple App Store**:
    - [ ] Native `CoreBluetooth` integration (seamless iPhone pairing)
    - [ ] iOS Background execution modes (`location`, `bluetooth-central`)
    - [ ] Build signed `.ipa` via Xcode for TestFlight & App Store review

---

## 🧪 Phase 6: Final Validation & Road Testing

- [ ] **Benchtop Electrical Test**:
  - [ ] Subject PCB input to 35V DC transient pulses; verify 3.3V/5V rails remain rock-solid without reset.
- [ ] **Thermal & Direct Sunlight Chamber Test**:
  - [ ] 65°C continuous operation for 2 hours under high brightness without thermal throttling.
- [ ] **Environmental Water Immersion Test**:
  - [ ] IP67 immersion test (1 meter depth for 30 minutes); check for zero water ingress or lens fogging.
- [ ] **Real-World Motorcycle Road Test**:
  - [ ] 50 km ride test validating BLE auto-reconnect on bike ignition cycle, silent auto-reroute on missed turns, and sunlight legibility.
